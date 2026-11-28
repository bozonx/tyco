import { computed, nextTick, onBeforeUnmount, ref, watch, type Ref } from 'vue'

import {
  resolveItemShift,
  resolveTargetIndex,
  type SortableRect,
} from '../lib/sortable/sortable-list'

const ITEM_SELECTOR = ':scope > [data-sortable-item]'
const AUTO_SCROLL_EDGE = 40
const AUTO_SCROLL_SPEED = 960
const DRAG_THRESHOLD = 4
let cancelActiveDrag: (() => void) | null = null

type SortAxis = 'x' | 'y'

interface ScrollContainer {
  element: HTMLElement
  startScroll: number
}

const scrollOf = (element: HTMLElement, axis: SortAxis) =>
  axis === 'x' ? element.scrollLeft : element.scrollTop

function scrollBy(element: HTMLElement, axis: SortAxis, delta: number) {
  if (axis === 'x') element.scrollLeft += delta
  else element.scrollTop += delta
}

/** The extent of an element along the axis, as the sortable math reads it */
function axisRect(element: HTMLElement, axis: SortAxis): SortableRect {
  const rect = element.getBoundingClientRect()
  return axis === 'x'
    ? { top: rect.left, height: rect.width }
    : { top: rect.top, height: rect.height }
}

interface DragSession {
  from: number
  pointerId: number
  handle: HTMLElement
  savedHandleTitle: string | null
  items: HTMLElement[]
  rects: SortableRect[]
  startY: number
  startX: number
  clientY: number
  clientX: number
  scrollers: ScrollContainer[]
  frame: number | null
  lastFrameTime: number | null
  active: boolean
}

function canScroll(element: HTMLElement, axis: SortAxis) {
  return axis === 'x'
    ? element.scrollWidth > element.clientWidth
    : element.scrollHeight > element.clientHeight
}

function findScrollParents(
  element: HTMLElement,
  axis: SortAxis
): ScrollContainer[] {
  const result: ScrollContainer[] = []
  let current: HTMLElement | null = element
  while (current) {
    const style = getComputedStyle(current)
    const overflow = axis === 'x' ? style.overflowX : style.overflowY
    if (
      (overflow === 'auto' || overflow === 'scroll') &&
      canScroll(current, axis)
    )
      result.push({ element: current, startScroll: scrollOf(current, axis) })
    current = current.parentElement
  }
  const root = document.scrollingElement as HTMLElement | null
  if (
    root &&
    canScroll(root, axis) &&
    !result.some(({ element }) => element === root)
  ) {
    result.push({ element: root, startScroll: scrollOf(root, axis) })
  }
  return result
}

/**
 * Pointer-driven reordering, vertical by default; swap mode preserves fixed
 * shortcut slots
 */
export function useSortableList(
  container: Ref<HTMLElement | null>,
  onMove: (from: number, to: number) => void,
  options: {
    mode?: 'sort' | 'swap'
    getItemKeys?: () => readonly unknown[]
    /** `x` for a row, e.g. tabs */
    axis?: SortAxis
  } = {}
) {
  const axis = options.axis ?? 'y'
  const along = (x: number, y: number) => (axis === 'x' ? x : y)
  const draggedIndex = ref<number | null>(null)
  const targetIndex = ref<number | null>(null)
  const offsetY = ref(0)
  let session: DragSession | null = null
  let disposed = false
  const settleAnimations = new Set<Animation>()
  const cancelSettle = () => {
    settleAnimations.forEach((animation) => animation.cancel())
    settleAnimations.clear()
  }

  const isSorting = computed(() => draggedIndex.value !== null)
  const items = () =>
    Array.from(
      container.value?.querySelectorAll<HTMLElement>(ITEM_SELECTOR) ?? []
    )
  const scrollDelta = (current: DragSession) =>
    current.scrollers.reduce(
      (sum, { element, startScroll }) =>
        sum + scrollOf(element, axis) - startScroll,
      0
    )

  const isValid = (current: DragSession) => {
    const next = items()
    return (
      next.length === current.items.length &&
      next.every(
        (item, index) =>
          item === current.items[index] &&
          Math.abs(axisRect(item, axis).height - current.rects[index].height) <=
            4
      )
    )
  }

  const update = () => {
    if (!session) return
    if (!isValid(session)) {
      finish(false)
      return
    }
    if (!session.active) {
      if (
        Math.hypot(
          session.clientX - session.startX,
          session.clientY - session.startY
        ) < DRAG_THRESHOLD
      )
        return
      session.active = true
      draggedIndex.value = session.from
      document.body.classList.add('is-sorting')
    }
    offsetY.value =
      along(session.clientX, session.clientY) -
      along(session.startX, session.startY) +
      scrollDelta(session)
    if (options.mode === 'swap') {
      targetIndex.value = session.items.findIndex((item) => {
        const rect = item.getBoundingClientRect()
        return (
          session!.clientY >= rect.top &&
          session!.clientY <= rect.bottom &&
          session!.clientX >= rect.left &&
          session!.clientX <= rect.right
        )
      })
      if (targetIndex.value < 0) targetIndex.value = null
    } else {
      targetIndex.value = resolveTargetIndex(
        session.rects,
        session.from,
        offsetY.value
      )
    }
  }

  const autoScroll = (time: number) => {
    if (!session) return
    session.frame = null
    const elapsedSeconds =
      session.lastFrameTime === null
        ? 0
        : Math.min(time - session.lastFrameTime, 32) / 1000
    session.lastFrameTime = time
    let shouldContinue = false
    for (const { element } of session.scrollers) {
      const bounds =
        element === document.scrollingElement
          ? {
              top: 0,
              bottom: window.innerHeight,
              left: 0,
              right: window.innerWidth,
            }
          : element.getBoundingClientRect()
      const [cross, crossStart, crossEnd] =
        axis === 'x'
          ? [session.clientY, bounds.top, bounds.bottom]
          : [session.clientX, bounds.left, bounds.right]
      if (cross < crossStart || cross > crossEnd) continue
      const [point, start, end] =
        axis === 'x'
          ? [session.clientX, bounds.left, bounds.right]
          : [session.clientY, bounds.top, bounds.bottom]
      const edge = Math.min(AUTO_SCROLL_EDGE, (end - start) / 2)
      const direction =
        point < start + edge
          ? -Math.min(1, (start + edge - point) / edge)
          : point > end - edge
            ? Math.min(1, (point - end + edge) / edge)
            : 0
      if (direction !== 0) shouldContinue = true
      const before = scrollOf(element, axis)
      scrollBy(element, axis, direction * AUTO_SCROLL_SPEED * elapsedSeconds)
      if (scrollOf(element, axis) !== before) break
    }
    update()
    if (session?.active && shouldContinue)
      session.frame = requestAnimationFrame(autoScroll)
  }

  const onPointerMove = (event: PointerEvent) => {
    if (!session || event.pointerId !== session.pointerId) return
    session.clientY = event.clientY
    session.clientX = event.clientX
    update()
    if (
      session?.active &&
      session.scrollers.length > 0 &&
      session.frame === null
    )
      session.frame = requestAnimationFrame(autoScroll)
  }

  const onDragStart = (event: DragEvent) => event.preventDefault()

  function finish(commit: boolean) {
    const current = session
    if (!current) return
    const valid = isValid(current)
    session = null
    if (cancelActiveDrag === onCancel) cancelActiveDrag = null
    window.removeEventListener('dragstart', onDragStart)
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', onPointerUp)
    window.removeEventListener('pointercancel', onPointerCancel)
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('blur', onCancel)
    window.removeEventListener('resize', onCancel)
    window.removeEventListener('scroll', update, true)
    current.handle.removeEventListener('lostpointercapture', onPointerCancel)
    if (current.savedHandleTitle !== null) {
      current.handle.setAttribute('title', current.savedHandleTitle)
    }
    if (current.frame !== null) cancelAnimationFrame(current.frame)
    if (current.handle.hasPointerCapture?.(current.pointerId))
      current.handle.releasePointerCapture(current.pointerId)
    if (current.active) document.body.classList.remove('is-sorting')
    const to = targetIndex.value
    const positions = new Map(
      current.items.map((item) => [item, item.getBoundingClientRect()])
    )
    draggedIndex.value = null
    targetIndex.value = null
    offsetY.value = 0
    if (commit && valid && current.active && to !== null && to !== current.from)
      onMove(current.from, to)
    if (current.active && valid)
      void nextTick(() => {
        if (
          disposed ||
          session ||
          document.documentElement.dataset.motion === 'reduce' ||
          window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
          container.value?.closest('[data-theme="eInk"]')
        )
          return
        items().forEach((item, index) => {
          const previousItem =
            options.mode === 'swap' && commit && to !== null
              ? current.items[
                  index === current.from
                    ? to
                    : index === to
                      ? current.from
                      : index
                ]
              : item
          const before = previousItem && positions.get(previousItem)
          if (!before || !item.animate) return
          const after = item.getBoundingClientRect()
          const x = before.left - after.left
          const y = before.top - after.top
          if (Math.abs(x) < 1 && Math.abs(y) < 1) return
          const animation = item.animate(
            [
              { transform: `translate(${x}px, ${y}px)` },
              { transform: 'translate(0, 0)' },
            ],
            { duration: 160, easing: 'cubic-bezier(0.2, 0, 0, 1)' }
          )
          settleAnimations.add(animation)
          animation.onfinish = () => settleAnimations.delete(animation)
        })
      })
  }

  const onPointerUp = (event: PointerEvent) => {
    if (!session || event.pointerId !== session.pointerId) return
    onPointerMove(event)
    finish(true)
  }
  const onPointerCancel = (event: PointerEvent) => {
    if (session && event.pointerId === session.pointerId) finish(false)
  }
  const onCancel = () => finish(false)
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    finish(false)
  }

  const startDrag = (index: number, event: PointerEvent) => {
    if (
      session ||
      event.button !== 0 ||
      event.isPrimary === false ||
      !container.value
    )
      return
    cancelSettle()
    const currentItems = items()
    if (!currentItems[index]) return
    cancelActiveDrag?.()
    cancelActiveDrag = onCancel
    event.preventDefault()
    const handle = event.currentTarget as HTMLElement
    const savedHandleTitle = handle.getAttribute('title')
    if (savedHandleTitle !== null) handle.removeAttribute('title')
    session = {
      from: index,
      pointerId: event.pointerId,
      handle,
      savedHandleTitle,
      items: currentItems,
      rects: currentItems.map((item) => axisRect(item, axis)),
      startY: event.clientY,
      startX: event.clientX,
      clientY: event.clientY,
      clientX: event.clientX,
      scrollers: findScrollParents(container.value, axis),
      frame: null,
      lastFrameTime: null,
      active: false,
    }
    try {
      handle.setPointerCapture?.(event.pointerId)
    } catch {
      if (savedHandleTitle !== null)
        handle.setAttribute('title', savedHandleTitle)
      session = null
      cancelActiveDrag = null
      return
    }
    handle.addEventListener('lostpointercapture', onPointerCancel)
    window.addEventListener('dragstart', onDragStart)
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('blur', onCancel)
    window.addEventListener('resize', onCancel)
    window.addEventListener('scroll', update, true)
  }

  const itemOffset = (index: number): number => {
    if (
      options.mode === 'swap' ||
      !session ||
      draggedIndex.value === null ||
      targetIndex.value === null
    )
      return 0
    if (index === draggedIndex.value) return offsetY.value
    return resolveItemShift(
      session.rects,
      draggedIndex.value,
      targetIndex.value,
      index
    )
  }
  if (options.getItemKeys)
    watch(() => [...options.getItemKeys!()], onCancel, { flush: 'sync' })
  onBeforeUnmount(() => {
    disposed = true
    onCancel()
    cancelSettle()
  })
  return {
    draggedIndex,
    targetIndex,
    isSorting,
    startDrag,
    itemOffset,
    cancel: onCancel,
  }
}
