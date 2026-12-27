Add-Type -AssemblyName System.Drawing

$outDir = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\build'))
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

function Add-RoundedRect($path, [single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
    $d = $r * 2
    $path.AddArc($x, $y, $d, $d, 180, 90)
    $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
    $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
    $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
    $path.CloseFigure()
}

function New-IconBitmap([int]$size) {
    $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)

    $scale = $size / 256.0
    $g.ScaleTransform($scale, $scale)

    $red = [System.Drawing.Color]::FromArgb(255, 201, 55, 44)
    $bg = New-Object System.Drawing.SolidBrush($red)
    $white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
    $cut = New-Object System.Drawing.SolidBrush($red)

    $bgPath = New-Object System.Drawing.Drawing2D.GraphicsPath
    Add-RoundedRect $bgPath 8 8 240 240 56
    $g.FillPath($bg, $bgPath)

    # 提手（描边圆角矩形，底部被盖子遮住）
    $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::White, 15)
    $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
    $handle = New-Object System.Drawing.Drawing2D.GraphicsPath
    Add-RoundedRect $handle 100 54 56 44 14
    $g.DrawPath($pen, $handle)

    # 盖子
    $lid = New-Object System.Drawing.Drawing2D.GraphicsPath
    Add-RoundedRect $lid 62 78 132 18 9
    $g.FillPath($white, $lid)

    # 桶身
    $body = New-Object System.Drawing.Drawing2D.GraphicsPath
    Add-RoundedRect $body 82 102 92 116 18
    $g.FillPath($white, $body)

    # 两条镂空竖线
    $slit1 = New-Object System.Drawing.Drawing2D.GraphicsPath
    Add-RoundedRect $slit1 108 124 12 58 6
    $g.FillPath($cut, $slit1)

    $slit2 = New-Object System.Drawing.Drawing2D.GraphicsPath
    Add-RoundedRect $slit2 136 124 12 58 6
    $g.FillPath($cut, $slit2)

    $g.Dispose()
    return $bmp
}

$sizes = @(256, 128, 64, 48, 32, 16)
$pngs = @()
foreach ($s in $sizes) {
    $bmp = New-IconBitmap $s
    $ms = New-Object IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $pngs += , $ms.ToArray()
    if ($s -eq 256) {
        $bmp.Save((Join-Path $outDir 'icon.png'), [System.Drawing.Imaging.ImageFormat]::Png)
    }
    $bmp.Dispose()
    $ms.Dispose()
}

$icoPath = Join-Path $outDir 'icon.ico'
$fs = [IO.File]::Create($icoPath)
$bw = New-Object IO.BinaryWriter($fs)
$bw.Write([UInt16]0)
$bw.Write([UInt16]1)
$bw.Write([UInt16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
    $s = $sizes[$i]
    $bytes = $pngs[$i]
    $dim = if ($s -ge 256) { 0 } else { $s }
    $bw.Write([Byte]$dim)
    $bw.Write([Byte]$dim)
    $bw.Write([Byte]0)
    $bw.Write([Byte]0)
    $bw.Write([UInt16]1)
    $bw.Write([UInt16]32)
    $bw.Write([UInt32]$bytes.Length)
    $bw.Write([UInt32]$offset)
    $offset += $bytes.Length
}
foreach ($bytes in $pngs) {
    $bw.Write($bytes)
}
$bw.Close()
$fs.Close()
Write-Output "icon generated: $icoPath"
