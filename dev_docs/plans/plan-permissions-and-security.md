# План: пересмотр модели прав, безопасности, секретов, инструментов и команд

Статус: согласованная целевая архитектура и пошаговый план реализации.  
Дата: 2026-12-01  
Связанные документы (подлежат актуализации, см. раздел 5):

- `dev_docs/architecture.md` («Operations, commands and tools», «Profile AI commands», «The http_request tool», «Tool sources and permissions», «Binding to the run», «Approvals», «Leak protection»)
- `dev_docs/config-storage.md` (секретные переменные вебхуков, `profile.json`, `tools.httpLocal`)
- `dev_docs/chat-files.md` (права `workspace/` и команд профиля)
- `dev_docs/plans/plan-chat-tools.md` (разделы 4, 4.1, 5.2)
- `docs/assistant-capabilities.md`
- `docs/plugins.md` (аннотации операций в `@tyco/plugin-sdk`)

---

## 1. Цель документа

Пересмотреть систему разрешений, подтверждений в чате, аннотаций MCP, HTTP-доступа, секретных переменных, обычных ИИ-команд (`core.aiTask`) и команд профиля (`core.profileTask`), чтобы:

1. **Убрать лишнюю ручную рутину и усталость от подтверждений** — не заставлять заранее вручную привязывать секреты к адресам в профиле, не переспрашивать в каждом новом чате одно и то же и не дробить правила по HTTP-методам.
2. **Следовать явным настройкам пользователя** — не обрубать жёстко то, для чего уже есть переключатели и карточки подтверждения (в том числе plain HTTP с секретом).
3. **Сделать команды профиля предсказуемым и изолированным контрактом** — с собственными правами на инструменты, HTTP/секреты, файлы профиля (`workspace/`) и проекты.
4. **Сохранить строгие инварианты безопасности в Rust** и понятную границу доверия между webview и бэкендом.

---

## 2. Аудит текущего состояния (по коду)

### 2.1. Подтверждения в чате и хранение разрешений

Решение о подтверждении принимают `apps/desktop-ui/src/lib/chat-tools/chat-tool-policy.ts` и `toolApproval` в `apps/desktop-ui/src/lib/chat-tools/chat-tool-registry.ts`, карточку показывает `ChatToolApproval.vue`.

Сейчас поведение «Всегда разрешать» и «Разрешить в этом чате» фрагментировано:

| Действие / случай | Текущее поведение | Проблема |
| --- | --- | --- |
| Простой инструмент (команда, плагин, MCP) | «Всегда разрешать» пишет `allow` в `AiProfile.tools` | Нормально, но в следующем чате с включённой памятью всё равно вылезает карточка `leakTarget` |
| Файлы проекта (`projects/<id>/`) | «Всегда разрешать» поднимает `AiProfile.projectPermissions[<id>]` | Работает хорошо |
| Файлы профиля (`workspace/`) | Перезапись, правка, перемещение и удаление в чате **всегда спрашивают** (`file-tools.ts:592-596`), «Всегда разрешать» нет | Невозможно перестать подтверждать правку собственных заметок в `workspace/` |
| HTTP-запись (`POST`/`PUT`/`PATCH`/`DELETE`) | `canAllowSession: isRead` (`http-tools.ts:386-394`), `canAllowAlways: false` | Даже в одном чате каждый `POST` (включая GraphQL / Notion / Jira search) требует «Разрешить один раз» |
| HTTP с секретной переменной | `asksEveryCall: true` (`http-tools.ts:381-384`), только «Один раз» и только HTTPS (`http_policy.rs:238-242`) | Постоянные подтверждения и жёсткий отказ на локальные `http://localhost` / `http://192.168...` |
| Карточка защиты от утечки (`leakTarget`) | В `ChatToolApproval.vue:66` кнопка «Всегда разрешать» скрыта (`!request.leakTarget`) | При включённой памяти (`memoryMode: 'auto'`) `web_search` и разрешённые инструменты спрашивают в **каждом новом чате** |
| Чувствительные файлы (`.env`, ключи) | Только «Один раз» или «В этом чате» для конкретного пути | Оправдано (глобально настраивается в `Настройки → Инструменты → Файлы с секретами`) |

Ключевое свойство проверки в Rust (`src-tauri/src/services/ai_tools/permissions.rs`): Rust проверяет жёсткие границы (`off`, `deny`, глобальное отключение, привязку окна к задаче в `run_binding.rs`), а подтверждения (`ask`) живут в доверенном webview (CSP без inline/remote-скриптов, плагины в песочнице без IPC).

### 2.2. Секретные переменные и plain HTTP

- В `http_policy.rs:233-242` и `http-tools.ts:377-378` действует жёсткий запрет на отправку секрета по plain HTTP в профиле везде (даже на `localhost` и в LAN), а в ИИ-команде — в интернете. Это конфликтует с тем, что у `http_request` уже есть 4 явных переключателя (`internetHttps`, `internetHttp`, `localNetwork`, `loopback`).
- В `services/net/request.rs:147-151` (`prepare_webhook`) стоит аналогичный жёсткий запрет `"A secret variable is sent over HTTPS only"`, мешающий отправлять вебхуки с секретной переменной на локальные HTTP-сервисы.
- Сейчас пользователь вынужден вручную отмечать секретные переменные в настройках каждого профиля, хотя при использовании в чате всё равно подтверждает запрос на карточке.

### 2.3. `asksAfterUntrustedContent` и чтение файлов

- `read_file` и `search_files` помечены `givesUntrustedContent: true` (`file-tools.ts:283, 318`).
- В `chat-tool-registry.ts:488-496` `asksAfterUntrustedContent` срабатывает для HTTP-записи и секретов после чтения *любого* файла или веб-страницы, если только нет `isAllowedForSession`.
- Если правило «Всегда разрешать» для конкретного `origin` не будет снимать `asksAfterUntrustedContent`, сценарий «прочитай `workspace/tasks.md` и добавь задачи в API» будет снова спрашивать в каждом чате, несмотря на нажатое «Всегда разрешать».

### 2.4. Команды профиля (`core.profileTask`) и вызов команд из чата

- Сейчас `core.profileTask` частично наследует `allow`-инструменты и `allow`-проекты профиля, а в `workspace/` Rust жёстко запрещает всё, кроме чтения и `createOnly` (`files.rs:649-666`). Секреты профиля в команду профиля не передаются (`SecretGrants::None`).
- При вызове любой команды (в том числе `core.aiTask` и `core.profileTask`) из чата окружение вызываемой команды уже полностью инкапсулировано (`input.text` на вход, текстовый ответ на выход, свой `ToolScope` и `ToolCallContext`).
- Однако при настройке по умолчанию (`pickedCommandIds === undefined`) в `command-tools.ts` в каждый профиль автоматически попадают `core.profileTask` **всех** остальных профилей.

### 2.5. Аннотации MCP и операций

- Аннотации MCP (`readOnlyHint`, `destructiveHint`, `openWorldHint`) задают умолчания политики (`readOnlyHint: true` → `allow`, иначе `ask`), защиту от утечки (`openWorldHint !== false`) и бейджи в UI.
- У всех команд (`commands`) сейчас зашиты одинаковые аннотации `COMMAND_TOOL` (`openWorldHint: true`), из-за чего даже локальные преобразования текста спрашивают про утечку.
- Глобальный переключатель «по категориям рисков» не нужен: иерархия «глобальный каталог → настройки профиля → узкие разрешения из чата» полностью покрывает управление без ослабления `trustedAnnotations`.

---

## 3. Целевая архитектура

### 3.1. Иерархия разрешений и единообразная модель «Всегда разрешать»

Уровни времени жизни решения едины для всех инструментов в чате профиля:
1. **Запретить** — отказ для этого вызова.
2. **Разрешить один раз** — только этот вызов, нигде не сохраняется.
3. **Разрешить в этом чате** — сохраняется в файле чата (`Chat.toolPermissions`), сбрасывается кнопкой в шапке чата.
4. **Всегда разрешать** — сохраняется **на уровне этого профиля** (действует во всех его чатах и быстрых запросах, не затрагивая другие профили).

Уровни хранения и их ответственность:

| Уровень | Где хранится | Синхронизируется? | Что решает |
| --- | --- | --- | --- |
| 1. Глобальный каталог | `UserConfig.tools.{sources,tools}` | Да | Полный запрет (`off`) источника или инструмента везде (кроме «Спросить у ИИ»). |
| 2. Настройки профиля | `AiProfile.tools`, `AiProfile.profileFilesAccess`, `AiProfile.projectPermissions`, `AiProfile.http` (+ `tools.httpLocal.profiles.<id>`) | Профиль — да; `httpLocal` — **нет** (устройство) | Базовая политика (`off / ask / allow`), доступ к `workspace/` и проектам, 4 строки сети HTTP, опциональный фильтр секретных переменных. |
| 3. «Разрешено из чата» (узкие правила в профиле) | `AiProfile.chatApprovals` (интернет-HTTP и `leakTarget`) + `tools.httpLocal.profiles.<id>.chatApprovals` (локальные HTTP `loopback`/`private`) | Интернет и `leakTarget` — да; локальные HTTP — **нет** (устройство) | Снимает `ask` для конкретного `origin` (и привязанных к нему секретов) или `leakTarget`. **Никогда не перекрывает `off`/`deny`.** В настройках профиля — просмотр и удаление. |
| 4. Разрешения текущего чата | `Chat.toolPermissions` (`allowed`, `leakAllowed`) | Вместе с файлом чата | Временные разрешения в этом чате. |
| 5. Разовое решение | Не хранится | — | «Разрешить один раз» / «Запретить». |

Что именно сохраняется в профиле при нажатии **«Всегда разрешать»**:

| Что спрашивало в чате | Что меняется в профиле | Где видно / как отозвать |
| --- | --- | --- |
| Простой инструмент (команда, плагин, MCP без динамического `leakTarget`) | Переключатель инструмента в `AiProfile.tools` → `allow`; явный `allow` в `AiProfile.tools` автоматически покрывает `leakTarget` этого инструмента (без дублирования в `chatApprovals`, а при возврате в `ask` защита от утечки автоматически возвращается) | `Профиль → Инструменты` |
| Файлы проекта (`projects/<id>/`) | Поднимается `AiProfile.projectPermissions[<projectId>]` (запись или запись+удаление) | `Профиль → Проекты` |
| Файлы профиля (`workspace/`) | Поднимается `AiProfile.profileFilesAccess` (изменение или полный доступ) | `Профиль → Файлы профиля` |
| HTTP-запрос (`http_request`) | Создаётся/дополняется правило для `origin` в `chatApprovals` (уровень `read` или `write`, добавляются задействованные `secretVariableIds`, покрывается `leakTarget` для `origin`) | `Профиль → HTTP-запросы` (локальные помечены «на этом устройстве») |
| Карточка защиты от утечки (`leakTarget`) для хостов (`web_search` → `host:s.jina.ai`, `web_fetch` → `host:<domain>`) и инструментов с умолчанием `allow` | Добавляется правило `leak` в `AiProfile.chatApprovals` | `Профиль → Инструменты` («Разрешено из чата») |
| Чувствительные файлы (`.env`, ключи) | «Всегда разрешать» не предлагается (только «Один раз» или «В этом чате» для конкретного пути) | Глобально: `Настройки → Инструменты → Файлы с секретами` |

Уточнения по UX карточек и сессионным разрешениям:

- **Явная область на кнопке «Всегда разрешать» (`ChatToolApproval.vue`):** кнопка не должна писать абстрактное «Всегда разрешать», когда разрешение узкое — она называет конкретную цель («Всегда для `https://api.example.com`», «Всегда для `docs.rs`», «Всегда в файлах профиля», «Всегда в проекте»), чтобы пользователь видел границы разрешения и не боялся её нажимать.
- **Запись в память после недоверенного контента:** «Разрешить в этом чате» для инструментов памяти (`memory_add`, `memory_replace`, `memory_rewrite`) использует единый сессионный скоуп памяти в этом чате, чтобы одно подтверждение не заставляло повторно подтверждать каждый следующий файл/топик памяти.
- **Ссылки из инструкций профиля:** URL, которые сам пользователь записал в `SOUL.md` профиля, передаются в `noteKnownText` при старте чата, чтобы `web_fetch` по собственным ссылкам профиля не вызывал ложную карточку `leakTarget`.

### 3.2. HTTP (`http_request`), секретные переменные и plain HTTP

1. **Секретные переменные в профиле без предварительной ручной привязки к адресу.**
   - По умолчанию профилю доступны **имена** всех секретных переменных из `Настройки → Переменные` (аналогично тому, как по умолчанию доступны все команды через `pickedCommandIds`).
   - В настройках HTTP профиля остаётся опциональный фильтр `pickedSecretVariableIds?: string[]` («Все секретные переменные / Только выбранные»), если пользователь хочет ограничить конкретный профиль.
   - Поле ручного ввода `origin` в настройках профиля **не требуется**: привязка `секрет ↔ origin` возникает автоматически в момент подтверждения запроса в чате.
2. **Ленивая привязка секрета при подтверждении в чате.**
   - `prepare_ai_http_request` в Rust валидирует запрос, резолвит DNS, определяет класс адреса и схему, не открывая соединение и не читая значение секрета.
   - Если соответствующая строка сети (`internetHttps`, `internetHttp`, `localNetwork`, `loopback`) стоит в `off` → мгновенный отказ в Rust.
   - Если в запросе есть секретные переменные, и хотя бы одна из них ещё **не привязана** к этому `origin` (в `chatApprovals` или разрешениях чата) → карточка подтверждения показывается **всегда**, даже если строка сети стоит в `allow` (защита от утечки секрета на чужой сайт через prompt injection).
   - Если пользователь нажал **«Всегда разрешать»**, пара `(variableId → origin)` сохраняется в правиле `origin` (в `AiProfile.chatApprovals` для интернета или в `tools.httpLocal.profiles.<id>.chatApprovals` для `loopback`/`private`). В дальнейшем запросы к этому `origin` с этим секретом (или без него) проходят без вопросов; попытка отправить этот секрет на другой `origin` снова спросит подтверждение.
   - В описании инструмента `http_request` для модели перечисляются доступные имена переменных (а если для переменной уже есть сохранённые `origin`, можно подсказывать их модели).
3. **Plain HTTP (`http://`) с секретами — по переключателям сети и подтверждению.**
   - Убираем жёсткий запрет на отправку секрета по plain HTTP в `http_policy.rs` и `http-tools.ts`.
   - Работают 4 существующих переключателя (`internetHttps`, `internetHttp`, `localNetwork`, `loopback`): если нужная строка `off` — отказ; если `ask` или `allow` — при первой отправке секрета на `http://...` карточка подтверждения показывает заметное предупреждение о незащищённом соединении («Секрет будет передан в открытом виде по HTTP»).
   - Поскольку `origin` включает схему (`https://host` ≠ `http://host`), сохранённое разрешение для `https://` никогда не сработает для `http://` (защита от downgrade-атаки сохраняется).
   - Для согласованности аналогично ослабляем жёсткий запрет plain HTTP для секретных переменных в вебхуках (`services/net/request.rs:147`), оставляя предупреждение в UI редактора вебхука.
4. **Единая гранулярность HTTP-правил для «Всегда разрешать» и «Разрешить в этом чате».**
   - Включаем `canAllowSession: true` и `canAllowAlways: true` для **всех** HTTP-запросов: чтения и записи (`POST`/`PUT`/`PATCH`/`DELETE`), с секретами и без.
   - **Не дробим правила по отдельным методам записи** (`POST` / `PUT` / `PATCH` / `DELETE`) ни в `chatApprovals` профиля, ни в сессионных разрешениях чата (`Chat.toolPermissions`, отказываясь от прежнего строкового `httpApprovalScope` с точным методом и списком переменных в ключе): оба уровня используют одну модель `HttpOriginApproval` с двумя уровнями доступа:
     - `access: 'read'` — покрывает `GET` и `HEAD`;
     - `access: 'write'` — покрывает все методы (`GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`) для этого `origin`.
   - Структура правила для `origin`:
     ```ts
     interface HttpOriginApproval {
       origin: string
       addressClass: AddressClass
       /** Отсутствует, если пользователь запомнил только привязку секрета при строке сети `allow` */
       access?: 'read' | 'write'
       /** Секретные переменные (по variableId), разрешённые для этого origin */
       secretVariableIds?: string[]
     }
     ```
   - Запрос к `origin` покрыт правилом (профильным или сессионным), если:
     - требуемый доступ (`read` или `write`) покрыт строкой сети (`allow`) или полем `rule.access` (`write` покрывает `read`);
     - каждая секретная переменная из запроса присутствует в `rule.secretVariableIds` (запрос без секретов или с подмножеством разрешённых секретов проходит без повторного вопроса).
   - Наличие правила для `origin` автоматически покрывает `leakTarget` (`origin:<origin>`).
   - **Батч-подтверждение (`canAllowBatch`):** для вызовов с непривязанным секретом или plain HTTP с секретом `canAllowBatch: false`, чтобы нажатие «Разрешить все» на первой карточке не могло молча одобрить параллельный запрос со сливом секрета на чужой `origin`.
   - **Локальные домены (`*.local`, LAN) и падение `preview`:**
     - При старте/резолве инструментов профиля известные классы локальных хостов (`private` / `loopback`) подгружаются в `learnedClasses` из `tools.httpLocal.profiles.<id>.chatApprovals`, чтобы `assumedClassOfHost` не принимал разрешённый локальный домен за `public` и не отклонял его до вызова Rust при `internetHttp: 'off'` (Rust в `prepare` по-прежнему перепроверяет реальный DNS и возвращает `addressClassChanged` при смене класса).
     - В `ChatToolApproval.vue` `origin` и имена секретных переменных берутся из `preview` с фолбэком на разобранный `HttpCall` запроса; если `prepare_ai_http_request` упал (нет `preview`), «Всегда разрешать» для такого вызова не предлагается.
5. **Поведение `asksAfterUntrustedContent`.**
   - Для памяти профиля защита после недоверенного контента сохраняется (с единым сессионным скоупом «В этом чате» для записи в память).
   - Для `http_request` защита `asksAfterUntrustedContent` срабатывает, когда запрос идёт по **широкому** правилу строки сети (`allow` на весь интернет/сеть), без явного разрешения на этот `origin`.
   - Если пользователь **явно** разрешил этот конкретный `origin` («В этом чате» или «Всегда разрешать» в `chatApprovals`), `asksAfterUntrustedContent` не переспрашивает повторно (чтобы сценарии «прочитать файл `workspace/tasks.md` → отправить в API» не прерывались в каждом чате).
6. **Граница доверия и неизменные инварианты Rust:**
   - В интерактивном чате профиля Rust проверяет доступность секретной переменной (`pickedSecretVariableIds`), переключатели 4 строк сети и все инварианты ниже, **но не проверяет `origin` секрета профиля** (пересматриваем прежний тезис из `dev_docs/architecture.md` и `plan-chat-tools.md` раздел 4.1): разовые и сессионные подтверждения не пишутся в конфиг, а `ask`-граница в TyCo обеспечивается доверенным webview. Для автономных команд (`core.aiTask`, `core.profileTask`) проверка точного `origin` секретной переменной в Rust сохраняется.
   - Неизменные инварианты Rust: `{{var:NAME}}` только в значениях заголовков (не в URL/теле/имени заголовка), минимальная длина секрета 4 символа, редактирование секрета из ответа/ошибок до обрезки, запрет cookies и системных заголовков, DNS-pinning и запрет смешанных классов адресов, запрет link-local/metadata, запрет редиректов на другой `origin`.

### 3.3. Файлы профиля (`workspace/`) в чате профиля

- Добавляем в `AiProfile` настройку `profileFilesAccess` (по умолчанию `'readAndCreate'` — как сейчас: чтение и создание новых файлов без спроса, перезапись/правка/перемещение/удаление спрашивают).
- Доступные уровни в `Профиль → Файлы профиля`:
  - `'readAndCreate'` *(по умолчанию)* — чтение и создание новых файлов (`createOnly`), изменение и удаление спрашивают;
  - `'write'` — чтение, создание, перезапись и правка существующих файлов без спроса; перемещение и удаление спрашивают;
  - `'full'` — полный доступ к `workspace/` без подтверждений (удаление по-прежнему идёт в системную корзину ОС).
- В чате для вызовов `write_file`/`edit_file`/`move_path`/`delete_path` в `workspace/` появляется кнопка **«Всегда разрешать»** (поднимает `profileFilesAccess` до `'write'` или `'full'`, аналогично проектам).

### 3.4. Команды профиля (`core.profileTask`) и вызов команд из чата

Отказываемся от наследования `allow`-инструментов и `allow`-проектов профиля. Команда профиля становится **самодостаточным контрактом**, который не ломается и не расширяется при изменении настроек чата профиля:

1. **Что команда профиля берёт от профиля:**
   - системные инструкции (`SOUL.md` / описание профиля);
   - память профиля — **только чтение** (если память включена в профиле);
   - папку файлов профиля (`workspace/`) и список подключённых к профилю проектов (как доступный контекст для настройки).
2. **Инструменты команды профиля:**
   - **Не наследуются** из `AiProfile.tools` (удаляем `Inherited::WhenAllowed`, `Inherited::WhenEnabled` в Rust и ветку наследования в `toolStateIn`).
   - В `ProfileCommandOperationConfig` поле `extraTools` заменяется на `tools: ToolRef[]` — такой же явный белый список инструментов, как у `core.aiTask` (веб, HTTP, системный инструмент, плагины, другие команды, позже MCP).
   - Упрощается `run_binding.rs`: `reachable_commands` для `core.profileTask` смотрит только на `tools` самой команды, а не тянет все команды профиля (`profile_commands`).
3. **HTTP и секреты команды профиля:**
   - Настраиваются на самой команде (`operationConfig.http: HttpCommandSettings` + локальный доступ `tools.httpLocal.commands.<commandId>`), **точно так же, как у `core.aiTask`**.
   - Поскольку автономная команда не показывает карточки подтверждения, при выборе секретной переменной в редакторе команды указывается её `origin` (разрешён и `http://`, если нужная строка сети команды стоит в `allow`, с предупреждением в UI).
4. **Права на файлы в команде профиля (отдельно от `tools`):**
   - `core:files` остаётся вне `tools` (файловые инструменты автоматически следуют правам на папки).
   - **Файлы профиля (`workspace/`):** явная настройка `profileFilesAccess` на команде (единая шкала с профилем плюс отключение и только чтение):
     - `'none'` — без доступа к файлам профиля (`workspace/` не передаётся в корни);
     - `'read'` — только чтение;
     - `'readAndCreate'` *(по умолчанию)* — чтение и создание новых файлов (`createOnly: true`);
     - `'write'` — чтение, создание, перезапись и правка существующих файлов без перемещения и удаления;
     - `'full'` — чтение, создание, перезапись, правка, перемещение и удаление (в корзину ОС).
   - **Проекты профиля:** вместо автоматического наследования всех `allow`-проектов и отдельного флага `writableProjectIds` команда хранит явные права `projectPermissions?: Record<string, 'read' | 'write' | 'full'>` только для тех подключённых проектов профиля, которые реально нужны этой команде (по умолчанию — пусто / либо выбранные пользователем при создании команды). Здесь `'write'` означает `{ read: 'allow', write: 'allow', delete: 'deny' }` (чтение, создание, правка и перезапись без перемещения и удаления), `'full'` — полный доступ (удаление в корзину ОС). Rust проверяет, что проект по-прежнему подключён к профилю (не отключён и не удалён).
   - **Чувствительные файлы:** в команде профиля `ask` по-прежнему превращается в `deny`.
5. **Защита от утечки в команде профиля:**
   - Все внешние инструменты команды выданы ей явно в `tools`, поэтому разделение на «унаследовано» vs «выдано явно» больше не нужно. В UI редактора и `docs/assistant-capabilities.md` явно указываем, что команда профиля видит память и выбранные файлы профиля.
6. **Вызов команд из чата профиля (`command-tools.ts`):**
   - Окружение вызываемой команды (в том числе `core.profileTask` другого профиля) остаётся полностью изолированным.
   - При настройке по умолчанию в профиле (`pickedCommandIds === undefined`) предлагаются все обычные команды и `core.profileTask` **этого** профиля; команды `core.profileTask` других профилей по умолчанию не подмешиваются, но могут быть явно выбраны пользователем в `pickedCommandIds` для делегирования между профилями.

### 3.5. Аннотации операций и MCP (закрытие раздела 4 `plan-chat-tools.md`)

1. **Аннотации операций:**
   - Добавить `annotations?: ToolAnnotations` в `OperationDefinition` (и в контракт операции в `@tyco/plugin-sdk` с проверкой по возможностям плагина).
   - `registered-operation-adapter.ts` берёт аннотации операции вместо захардкоженного `COMMAND_TOOL`.
   - Встроенные локальные операции (преобразования текста и т. п.) получают `READ_ONLY_TOOL` (`openWorldHint: false`) → перестают вызывать ложные вопросы про утечку. В `command-tools.ts` таким встроенным локальным операциям (`openWorldHint: false`) не ставится `givesUntrustedContent: true`, чтобы они не вызывали ложные подтверждения записи в память на весь оставшийся чат.
   - Политика команды по умолчанию в профиле остаётся `ask`.
   - Скрипты (`core.script`) и вебхуки (`core.webhook`) получают `destructiveHint: true, openWorldHint: true`.
   - ИИ-команды (`core.aiTask`, `core.profileTask`) остаются `COMMAND_TOOL` (`destructiveHint: false, openWorldHint: true`).
   - Сторонние плагины по-прежнему проходят через `trustedAnnotations` → их аннотации не снимают `ask`, `openWorldHint` и `givesUntrustedContent`.
2. **Доверенные MCP-серверы (задел до фазы 5):**
   - По умолчанию сервер недоверенный (аннотации не снимают `ask` и `openWorldHint`).
   - Доверие — явная галочка в настройках сервера с предупреждением, автоматически сбрасываемая при изменении команды запуска или URL сервера.

---

## 4. План реализации по этапам

Фичи команд профиля и HTTP-инструмента не выпущены, поэтому миграции конфигов не требуются — меняем структуры напрямую (с обновлением `packages/shared`, Rust-моделей, фикстуры `profile-command-access.json` и `pnpm generate:desktop`).

### Этап 1. HTTP-политика, plain HTTP с секретами, модель `HttpOriginApproval` для сессии и доступность секретных переменных

- **Shared / Rust:**
  - В `AiProfile.http` заменить `secretVariableIds: string[]` на опциональный фильтр `pickedSecretVariableIds?: string[]` (когда не задан — профилю доступны все секретные переменные по имени).
  - Добавить тип `HttpOriginApproval` в shared/Rust-модели (понадобится для сессионных и профильных правил).
  - В `src-tauri/src/services/ai_tools/http_policy.rs`: убрать жёсткий запрет на plain HTTP с секретами (в профиле и командах), проверять только переключатели 4 строк сети и доступность секретной переменной; для команд оставить проверку точного `origin` (включая схему `http://` или `https://`).
  - В `src-tauri/src/services/net/request.rs`: разрешить секретные переменные в plain HTTP вебхуках (оставить предупреждение в UI редактора вебхука).
  - Прогнать `pnpm generate:desktop`.
- **Frontend:**
  - Новая чистая модель `lib/chat-tools/http-origin-approval.ts` (или `lib/ai-profiles/profile-chat-approvals.ts`) с unit-тестами: сопоставление `HttpOriginApproval` (`read` ≤ `write`, `secretVariableIds` подмножеством), слияние правил, покрытие `leakTarget`.
  - `lib/chat-tools/chat-tool-policy.ts`, `lib/chat-tools/http-access.ts`, `lib/chat-tools/http-tools.ts`: убрать `asksEveryCall` и запрет plain HTTP, перевести «Разрешить в этом чате» для HTTP со старого `httpApprovalScope` (с точным методом) на единую модель `HttpOriginApproval` в `Chat.toolPermissions`, включить `canAllowSession: true` для записи и секретов, отключить `canAllowBatch` для вызовов с непривязанным секретом или plain HTTP с секретом, добавить заметное предупреждение (`approvalNoticeKey`) при отправке секрета по `http://`, проверять привязку секрета к `origin` (всегда спрашивать для новой пары `секрет + origin`).
  - `ChatToolApproval.vue`: фолбэк показа `origin` и имён секретных переменных из разобранного запроса при отсутствии `preview`.
  - `SettingsProfileHttpSection.vue` и `HttpToolSettings.vue`: для профиля — переключение «Все секретные переменные / Выбранные» (как у команд); для команд — предупреждение при `http://` origin без блокировки.
- **Проверки:** обновить unit-тесты Rust и TS, локали; прогнать `pnpm check`, `pnpm test`, `pnpm check:rust`, `pnpm test:rust`.

### Этап 2. Права на файлы профиля (`workspace/`), «Разрешено из чата» в профиле и «Всегда разрешать» для HTTP, утечек и памяти

- **Shared / Rust:**
  - Добавить `profileFilesAccess?: 'readAndCreate' | 'write' | 'full'` в `AiProfile`.
  - Добавить `chatApprovals` в `AiProfile` (для `public` HTTP `HttpOriginApproval` и `leakTargets`) и в `tools.httpLocal.profiles.<id>` (для `private`/`loopback` HTTP `HttpOriginApproval`) + валидацию в Rust.
  - Прогнать `pnpm generate:desktop`.
- **Frontend:**
  - `lib/chat-tools/file-tools.ts`, `lib/ai-profiles/profile-always-allow.ts`: учитывать `profileFilesAccess` в `accessFor` и `alwaysAllowTarget` для `workspace/`.
  - Расширить модель `chatApprovals`: разделение shared / device по `addressClass`, слияние при новом «Всегда разрешать», инициализация `learnedClasses` в `http-tools.ts` из `tools.httpLocal.profiles.<id>.chatApprovals` (чтобы `*.local` / LAN-домены не отклонялись до `prepare` при `internetHttp: 'off'`).
  - `lib/chat-tools/chat-tool-registry.ts`, `lib/chat-tools/chat-tools-session.ts`, `lib/chat-tools/memory-tools.ts`:
    - интеграция профильных `chatApprovals` и учёт явного разрешения `origin` в `asksAfterUntrustedContent`;
    - явный `allow` инструмента в `AiProfile.tools` (без динамического `tool.leakTarget`) автоматически покрывает `leakTarget` этого инструмента;
    - поддержка `alwaysAllow` для карточек `leakTarget` (хосты и инструменты с `defaultPolicy: 'allow'`);
    - единый сессионный скоуп «В этом чате» для записи в память профиля;
    - передача URL из `SOUL.md` профиля в `noteKnownText`.
  - `ChatToolApproval.vue`: разрешить кнопку «Всегда разрешать» для HTTP (с секретами и без, но только при успешном `preview`), `workspace/` и карточек `leakTarget` (убрать `!request.leakTarget`); явно указывать область на кнопке («Всегда для `origin` / хоста / файлов профиля»).
  - UI настроек профиля: выбор уровня для `Файлы профиля` (`workspace/`), блок разрешённых из чата HTTP-адресов и секретов в `SettingsProfileHttpSection.vue` и блок `leakTarget` в `SettingsProfileToolsSection.vue` (просмотр, пометка «на этом устройстве», удаление обычной не-красной кнопкой).
- **Проверки:** обновить локали и тесты; прогнать TS + Rust проверки.

### Этап 3. Команды профиля: самостоятельный контракт и фильтрация в чате

- **Shared / Rust:**
  - `ProfileCommandOperationConfig`: заменить `extraTools` на `tools: ToolRef[]`, добавить `http?: HttpCommandSettings`, `profileFilesAccess?: 'none' | 'read' | 'readAndCreate' | 'write' | 'full'`, `projectPermissions?: Record<string, 'read' | 'write' | 'full'>`.
  - `src-tauri/src/services/ai_tools/permissions.rs`: убрать `Inherited` и наследование от профиля для `ProfileCommand`.
  - `src-tauri/src/services/ai_tools/http_policy.rs`: для `ProfileCommand` читать `operationConfig.http` + `tools.httpLocal.commands.<commandId>` и секреты самой команды.
  - `src-tauri/src/services/ai_tools/files.rs`: для `ProfileCommand` применять `profileFilesAccess` к `workspace/` (`'none'` исключает корень, `'write'` разрешает запись/правку без перемещения/удаления) и `projectPermissions` команды к проектам (`'write'` → `{ read: 'allow', write: 'allow', delete: 'deny' }`, проверяя, что проект подключён к профилю).
  - `src-tauri/src/services/ai_tools/run_binding.rs`: убрать `profile_commands` из `reachable_commands` для `core.profileTask`.
  - Обновить `packages/shared/fixtures/profile-command-access.json` и прогнать `pnpm generate:desktop`.
- **Frontend:**
  - `lib/chat-tools/tool-catalog.ts`, `lib/profile-commands/profile-command-config.ts`, `lib/profile-commands/profile-command-runtime.ts`, `lib/chat-tools/file-tools.ts`, `lib/chat-tools/desktop-chat-tools.ts`.
  - `lib/chat-tools/command-tools.ts`: при `pickedCommandIds === undefined` не включать `core.profileTask` чужих профилей (только обычные команды и команды текущего профиля; чужие можно выбрать явно).
  - Редактор команды профиля (`AiCommandOperationFields.vue`, `SettingsProfileCommandTools.vue`, `AiCommandAddToolModal.vue`): единый выбор инструментов и HTTP-настроек + блок прав на файлы профиля (`workspace/`) и проекты профиля.
- **Проверки:** обновить локали и тесты; прогнать TS + Rust проверки.

### Этап 4. Аннотации операций и актуализация устаревшей документации

- Добавить `annotations?: ToolAnnotations` в `OperationDefinition` и `@tyco/plugin-sdk`.
- Проставить аннотации встроенным операциям (`READ_ONLY_TOOL` для локальных, `destructiveHint: true, openWorldHint: true` для `core.script` и `core.webhook`).
- Протянуть `annotations` в `registered-operation-adapter.ts` с проверкой `trustedAnnotations` для сторонних плагинов; в `command-tools.ts` не ставить `givesUntrustedContent: true` встроенным локальным операциям (`openWorldHint: false`).
- Выполнить полную актуализацию устаревших документов по списку из раздела 5; после завершения всех этапов удалить этот временный файл плана.

---

## 5. Устаревшие документы, противоречащие новому плану (обязательно обновить)

При реализации (или в рамках Этапа 4) необходимо переписать противоречащие новому контракту утверждения в следующих документах:

1. **`dev_docs/architecture.md`**
   - *«Profile AI commands»*: убрать описание наследования `allow`-инструментов, `extraTools`, `Inherited` и наследования прав проектов; описать самостоятельный контракт (`tools`, `http`, `profileFilesAccess`, `projectPermissions`).
   - *«The http_request tool»*:
     - убрать утверждения «A secret is never sent over plain HTTP to the internet, and a profile's only over HTTPS», «every call with a secret asks, allow once only», «A profile command gets none of its profile's secrets (`SecretGrants::None`)» и «Once allowed chat calls are remembered in the profile, Rust will check the origin of a profile's secret again»;
     - заменить `HttpSettings.secretVariableIds` на опциональный фильтр `pickedSecretVariableIds`;
     - описать единую модель `HttpOriginApproval` (`read` / `write`, `secretVariableIds`) для сессии и `chatApprovals` профиля (shared vs `httpLocal`), ленивую привязку секретов на карточке, предзагрузку `learnedClasses` из `httpLocal` и отсутствие `canAllowBatch` для непривязанных секретов / plain HTTP с секретом.
   - *«Tool sources and permissions»*, *«Binding to the run»*, *«Approvals»*, *«Leak protection»*: убрать `extraTools` и `profile_commands` из `reachable_commands`, описать `profileFilesAccess`, покрытие `leakTarget` явным `allow` в `AiProfile.tools`, «Всегда разрешать» для `workspace/`, HTTP и `leakTarget`, единый сессионный скоуп памяти и отмену разделения «унаследовано / выдано явно» в `core.profileTask`.
2. **`dev_docs/config-storage.md`**
   - Раздел про секретные переменные вебхуков: убрать утверждение «it goes over HTTPS only (`request::resolve_secret`)», отразив разрешение plain HTTP с предупреждением в UI редактора вебхука.
   - Раздел про `profile.json` и `tools.httpLocal`: документировать `pickedSecretVariableIds`, `profileFilesAccess`, а также разделение `chatApprovals` на синхронизируемые (интернет-HTTP и `leakTargets` в `profile.json`) и локальные для устройства (`loopback`/`private` HTTP в `tools.httpLocal.profiles.<id>`).
3. **`dev_docs/chat-files.md`**
   - Обновить описание прав на `workspace/` в чате профиля (настраиваемый `profileFilesAccess`: `readAndCreate` / `write` / `full`, вместо жёсткого «всегда спрашивает на изменение/удаление»).
   - Обновить описание `profileCommand`: вместо наследования проектов профиля и жёсткого запрета правок в `workspace/` описать собственные `profileFilesAccess` (`none` / `read` / `readAndCreate` / `write` / `full`) и `projectPermissions` команды.
4. **`dev_docs/plans/plan-chat-tools.md`**
   - Закрыть пункты раздела 4 («Аннотации операций», «`destructiveHint` у `COMMAND_TOOL`», «Доверенный MCP-сервер»).
   - Обновить/закрыть раздел 4.1 («Список «Разрешено из чата»»): убрать устаревшее описание формата «метод, origin, переменные», «её видят команды профиля» и «Rust по ней снова проверяет адрес секрета профиля», заменив ссылкой на итоговый контракт в `dev_docs/architecture.md`.
5. **`docs/assistant-capabilities.md`**
   - Раздел про файлы профиля (`workspace/`): указать настраиваемые уровни доступа и возможность «Всегда разрешать».
   - Раздел про **HTTP requests** и **Keys and tokens**: убрать устаревшие ограничения («a write is allowed one call at a time», «tick it under Secret variables in the HTTP settings of a profile», «allowed for that one call only», «only over HTTPS»); описать ленивую привязку секрета к `origin`, `read`/`write` на `origin` («В этом чате» и «Всегда»), предупреждение при plain HTTP с секретом.
   - Раздел про команды и команды профиля: уточнить, что команды профиля настроены независимо от чата профиля (видимость памяти и выбранных файлов/проектов), а чужие команды профиля не подмешиваются в чат по умолчанию.
6. **`docs/plugins.md`**
   - Документировать новое опциональное поле `annotations?: ToolAnnotations` в контракте операции (`@tyco/plugin-sdk`) и правило `trustedAnnotations` для сторонних плагинов.
