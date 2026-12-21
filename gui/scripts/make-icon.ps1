# Generate multi-size application icon: gui/shell/assets/app.ico
# Sizes: 16/24/32/48/64/128/256, PNG-compressed entries
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$outIco = Join-Path $PSScriptRoot '..\shell\assets\app.ico'
$sizes = 16, 24, 32, 48, 64, 128, 256
$images = @()
$glyph = [string][char]0x94C1

foreach ($size in $sizes) {
    $bmp = New-Object System.Drawing.Bitmap $size, $size
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    $g.Clear([System.Drawing.Color]::Transparent)

    $pad = [single]($size * 0.03)
    $w = [single]($size - $pad * 2)
    $radius = [single]($w * 0.24)
    $d = [single]($radius * 2)
    $rect = New-Object System.Drawing.RectangleF $pad, $pad, $w, $w
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddArc($rect.X, $rect.Y, $d, $d, 180, 90)
    $path.AddArc($rect.Right - $d, $rect.Y, $d, $d, 270, 90)
    $path.AddArc($rect.Right - $d, $rect.Bottom - $d, $d, $d, 0, 90)
    $path.AddArc($rect.X, $rect.Bottom - $d, $d, $d, 90, 90)
    $path.CloseFigure()

    $c1 = [System.Drawing.Color]::FromArgb(255, 63, 131, 255)
    $c2 = [System.Drawing.Color]::FromArgb(255, 27, 86, 214)
    $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush $rect, $c1, $c2, 55.0
    $g.FillPath($brush, $path)

    $fontSize = [single]([Math]::Max(8, $size * 0.54))
    $font = New-Object System.Drawing.Font('Microsoft YaHei', $fontSize, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
    $sf = New-Object System.Drawing.StringFormat
    $sf.Alignment = [System.Drawing.StringAlignment]::Center
    $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
    $textRect = New-Object System.Drawing.RectangleF 0, ([single]($size * 0.01)), $size, $size
    $g.DrawString($glyph, $font, [System.Drawing.Brushes]::White, $textRect, $sf)

    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $images += , @($size, $ms.ToArray())
    $ms.Dispose()
    $g.Dispose()
    $bmp.Dispose()
}

$dir = Split-Path -Parent $outIco
if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
if (Test-Path $outIco) { Remove-Item -LiteralPath $outIco -Force }

$fs = New-Object System.IO.FileStream($outIco, [System.IO.FileMode]::Create)
$bw = New-Object System.IO.BinaryWriter($fs)
$bw.Write([uint16]0)
$bw.Write([uint16]1)
$bw.Write([uint16]$images.Count)
$offset = 6 + 16 * $images.Count
foreach ($entry in $images) {
    $size = [int]$entry[0]
    $bytes = [byte[]]$entry[1]
    $widthByte = if ($size -ge 256) { [byte]0 } else { [byte]$size }
    $heightByte = $widthByte
    $bw.Write($widthByte)
    $bw.Write($heightByte)
    $bw.Write([byte]0)
    $bw.Write([byte]0)
    $bw.Write([uint16]1)
    $bw.Write([uint16]32)
    $bw.Write([uint32]$bytes.Length)
    $bw.Write([uint32]$offset)
    $offset += $bytes.Length
}
foreach ($entry in $images) {
    $bytes = [byte[]]$entry[1]
    $bw.Write($bytes)
}
$bw.Flush()
$bw.Dispose()
$fs.Dispose()
Write-Output "Generated $outIco ($((Get-Item $outIco).Length) bytes, $($images.Count) sizes)"
