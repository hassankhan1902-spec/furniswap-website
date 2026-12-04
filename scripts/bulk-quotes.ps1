# Creates quotes in the admin panel from the "FurniSwap Lead Photos" folders, with no browser clicking.
#
# 1. Fill in quotes.csv (columns: Phone,Name,Items,PhotosPerItem), e.g.
#      0333 5589448,Ali Khan,sofa-3;table-center,5;2
#    Items are item type keys separated by ;  PhotosPerItem splits the folder's photos between the
#    items in order (optional; all photos go to the first item if left empty).
#    The photos are read from "<PhotosRoot>\+92 333 5589448" (the folder named by the phone number).
# 2. Run:  powershell -ExecutionPolicy Bypass -File scripts\bulk-quotes.ps1 -Csv quotes.csv
#    It asks for the admin password (typed by you, never stored) and creates one quote per row.
param(
  [Parameter(Mandatory = $true)][string]$Csv,
  [string]$Site = 'https://furniswap.pk',
  [string]$PhotosRoot = "$env:USERPROFILE\Desktop\FurniSwap Lead Photos",
  [switch]$DryRun
)
Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = 'Stop'
$jar = Join-Path $env:TEMP 'furniswap-admin-cookies.txt'
$tmp = Join-Path $env:TEMP 'furniswap-bulk'
New-Item -ItemType Directory -Force $tmp | Out-Null

function Get-PhoneFolder([string]$phone) {
  $d = ($phone -replace '\D', '')
  if ($d.StartsWith('0')) { $d = $d.Substring(1) } elseif ($d.StartsWith('92')) { $d = $d.Substring(2) }
  "+92 $($d.Substring(0,3)) $($d.Substring(3))"
}

# Photos over ~1.4 MB are shrunk, because the server rejects files above 1.5 MB.
function Get-UploadFile($file) {
  if ($file.Length -le 1400KB) { return $file.FullName }
  $img = [System.Drawing.Image]::FromFile($file.FullName)
  $scale = [Math]::Min(1.0, 1600 / [Math]::Max($img.Width, $img.Height))
  $w = [int]($img.Width * $scale); $h = [int]($img.Height * $scale)
  $bmp = New-Object System.Drawing.Bitmap $w, $h
  [System.Drawing.Graphics]::FromImage($bmp).DrawImage($img, 0, 0, $w, $h)
  $out = Join-Path $tmp ($file.BaseName + '.jpg')
  $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Jpeg)
  $bmp.Dispose(); $img.Dispose()
  return $out
}

if (-not $DryRun) {
  $secure = Read-Host 'Admin password' -AsSecureString
  $pw = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
  $body = @{ password = $pw } | ConvertTo-Json -Compress
  $bodyFile = Join-Path $tmp 'login.json'
  [IO.File]::WriteAllText($bodyFile, $body)
  $r = curl.exe -s -c $jar -H 'Content-Type: application/json' -H "Origin: $Site" --data-binary "@$bodyFile" "$Site/api/admin-login"
  Remove-Item $bodyFile
  if ($r -notmatch '"ok":\s*true') { throw "Sign-in failed: $r" }
}

foreach ($row in Import-Csv $Csv) {
  $folder = Join-Path $PhotosRoot (Get-PhoneFolder $row.Phone)
  if (-not (Test-Path $folder)) { Write-Warning "No photo folder for $($row.Phone): $folder"; continue }
  $photos = Get-ChildItem $folder -File | Where-Object { $_.Extension -match '^\.(jpe?g|png|webp)$' } | Sort-Object Name
  $keys = @($row.Items -split ';' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
  if (-not $photos -or -not $keys) { Write-Warning "Skipping $($row.Phone): no photos or no items."; continue }
  $counts = if ($row.PhotosPerItem) { @($row.PhotosPerItem -split ';' | ForEach-Object { [int]$_ }) } else { @($photos.Count) }
  $itemsJson = ConvertTo-Json -Compress -InputObject @($keys | ForEach-Object { @{ typeKey = $_; ageKey = 'unknown' } })

  $args2 = @('-s', '-b', $jar, '-F', "name=$($row.Name)", '-F', "phone=$($row.Phone)", '-F', "items=$itemsJson")
  $i = 0; $itemIdx = 0; $used = 0
  foreach ($p in $photos) {
    while ($itemIdx -lt $counts.Count - 1 -and $used -ge $counts[$itemIdx]) { $itemIdx++; $used = 0 }
    $args2 += @('-F', "photos=@$(Get-UploadFile $p)", '-F', "photo_item=$itemIdx")
    $used++; $i++
  }
  if ($DryRun) { Write-Host "[dry run] $($row.Name) $($row.Phone): $i photos, items $($keys -join ', ')"; continue }
  $res = & curl.exe @args2 "$Site/api/admin/new-quote"
  Write-Host "$($row.Name) $($row.Phone): $res"
}
if (-not $DryRun) { Remove-Item $jar -ErrorAction SilentlyContinue }
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
