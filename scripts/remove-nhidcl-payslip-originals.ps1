# Run on the API storage host after committing the matching NHIDCL reset.
# Manifest is the JSON value returned by that SQL, not a directory listing.
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][string]$Manifest,
    [Parameter(Mandatory)][string]$StorageRoot
)

$ErrorActionPreference = 'Stop'
$entries = @(Get-Content -Raw -LiteralPath $Manifest | ConvertFrom-Json)
if ($entries.Count -ne 50) { throw 'Expected the 50 original files in the NHIDCL reset manifest.' }
$root = Get-Item -LiteralPath $StorageRoot
if (-not $root.PSIsContainer) { throw 'StorageRoot must be the API_LOCAL attachments directory.' }
$paths = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
$pending = [System.Collections.Generic.List[string]]::new()
foreach ($entry in $entries) {
    if ($entry.serverCode -cne 'API_LOCAL' -or
        $entry.storageKey -cnotmatch '^client-42/excel_payslip_original/0/excel_workbook/2026/[0-9a-f]{32}\.xlsx\z' -or
        $entry.sha256 -notmatch '^[0-9a-fA-F]{64}\z' -or [long]$entry.sizeBytes -le 0) {
        throw 'Unexpected storage key, hash or size. Check the SQL manifest.'
    }
    $path = [IO.Path]::GetFullPath([IO.Path]::Combine($root.FullName, $entry.storageKey))
    if (-not $paths.Add($path)) { throw "Duplicate manifest entry: $path" }
    $ancestor = [IO.FileInfo]::new($path).Directory
    while ($null -ne $ancestor) {
        if ($ancestor.Exists -and ($ancestor.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "A storage directory is a link: $($ancestor.FullName)"
        }
        $ancestor = $ancestor.Parent
    }
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { continue }
    $file = Get-Item -Force -LiteralPath $path
    if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $file.Length -ne [long]$entry.sizeBytes -or
        (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash -ne $entry.sha256) {
        throw "File differs from the database manifest: $path"
    }
    $pending.Add($path)
}
foreach ($path in $pending) {
    if ($PSCmdlet.ShouldProcess($path, 'Permanently delete NHIDCL original workbook')) {
        Remove-Item -LiteralPath $path -Force
    }
}
Write-Output ("Matched {0} of {1} manifest files on this host. Already absent here: {2}." -f $pending.Count, $entries.Count, ($entries.Count - $pending.Count))
