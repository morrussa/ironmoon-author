$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$picker = [System.Windows.Forms.FolderBrowserDialog]::new()
$picker.Description = 'Select a project or output folder'
$picker.ShowNewFolderButton = $true
try {
    $initial = [Environment]::GetEnvironmentVariable('RR_PICK_DIRECTORY_INITIAL')
    if ($initial -and (Test-Path -LiteralPath $initial -PathType Container)) {
        $picker.SelectedPath = $initial
    }
    if ($picker.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
        ConvertTo-Json -InputObject $picker.SelectedPath -Compress
    } else {
        Write-Output 'null'
    }
} finally {
    $picker.Dispose()
}
