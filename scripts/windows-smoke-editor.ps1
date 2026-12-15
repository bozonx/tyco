param(
    [Parameter(Mandatory)][string] $Directory,
    [Parameter(Mandatory)][string] $Title
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms

$form = [Windows.Forms.Form]::new()
$form.Text = $Title
$editor = [Windows.Forms.TextBox]::new()
$editor.Multiline = $true
$editor.Dock = 'Fill'
$form.Controls.Add($editor)
$form.ActiveControl = $editor
$form.Add_Shown({ $form.Activate() })
$textPath = Join-Path $Directory "$Title.text"
$focusPath = Join-Path $Directory "$Title.focused"
$blurPath = Join-Path $Directory "$Title.blurs"
[IO.File]::WriteAllText($textPath, '')
[IO.File]::WriteAllText($blurPath, '')
$editor.Add_TextChanged({ [IO.File]::WriteAllText($textPath, $editor.Text) })
$form.Add_Activated({
    $editor.Focus() | Out-Null
    [IO.File]::WriteAllText($focusPath, 'True')
})
$form.Add_Deactivate({
    [IO.File]::WriteAllText($focusPath, 'False')
    [IO.File]::AppendAllText($blurPath, '1')
})
[Windows.Forms.Application]::Run($form)
