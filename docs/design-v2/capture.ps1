# ATNAS UI v2 · 样机截图脚本（Edge headless，无新增依赖）
# 用法：powershell -File capture.ps1      # 全部页面（或 pwsh -File）
#       powershell -File capture.ps1 -Pages photos
param([string[]]$Pages = @('desktop', 'photos', 'files'))

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$edge  = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
$root  = Split-Path -Parent $MyInvocation.MyCommand.Path
$proto = Join-Path $root 'proto'
$shots = Join-Path $root 'shots'
$ud    = Join-Path $proto '_ud'
$tmp   = Join-Path $proto '_raw.png'
New-Item -ItemType Directory -Force -Path $shots | Out-Null

function Invoke-Shot([string]$url, [int]$w, [int]$h, [int]$dsf) {
  if (Test-Path $tmp) { Remove-Item $tmp -Force }
  $argv = @(
    '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
    "--force-device-scale-factor=$dsf", '--virtual-time-budget=3000',
    "--screenshot=$tmp", "--window-size=$w,$h", "--user-data-dir=$ud", $url
  )
  Start-Process -FilePath $edge -ArgumentList $argv -NoNewWindow -Wait 2>$null | Out-Null
  if (-not (Test-Path $tmp)) { throw "screenshot failed: $url" }
  return $tmp
}

function Save-Crop([string]$src, [string]$dst, [int]$w, [int]$h) {
  $img = [System.Drawing.Image]::FromFile($src)
  $bmp = New-Object System.Drawing.Bitmap($w,$h)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.DrawImage($img, (New-Object System.Drawing.Rectangle(0,0,$w,$h)), (New-Object System.Drawing.Rectangle(0,0,$w,$h)), [System.Drawing.GraphicsUnit]::Pixel)
  $bmp.Save($dst, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose(); $img.Dispose()
}

foreach ($p in $Pages) {
  foreach ($t in @('dark', 'light')) {
    # 桌面 1440×900（1x）
    $u = "file:///$($proto -replace '\\','/')/$p.html?theme=$t"
    Invoke-Shot $u 1440 900 1 | Out-Null
    Copy-Item $tmp (Join-Path $shots "$p-$t-1440.png") -Force
    Write-Host "shots/$p-$t-1440.png"

    # 手机 390×844（经 iframe 取得真实 390 视口，2x 输出后裁切）
    $u2 = "file:///$($proto -replace '\\','/')/_frame.html?p=$p.html&theme=$t"
    Invoke-Shot $u2 500 900 2 | Out-Null
    Save-Crop $tmp (Join-Path $shots "$p-$t-390.png") 780 1688
    Write-Host "shots/$p-$t-390.png"

    # 自检图（仅桌面）：data-noborder=1 —— 去掉一切描边与投影后层级应仍成立
    if ($p -eq 'desktop') {
      $u3 = "file:///$($proto -replace '\\','/')/desktop.html?theme=$t&noborder=1"
      Invoke-Shot $u3 1440 900 1 | Out-Null
      Copy-Item $tmp (Join-Path $shots "desktop-$t-1440-noborder.png") -Force
      Write-Host "shots/desktop-$t-1440-noborder.png"
    }
  }
}

Remove-Item $tmp -Force -ErrorAction SilentlyContinue
Write-Host 'done.'
