# Draw the workbench mark from src/ui/brand.html at common Windows icon sizes.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$sizes = @(16,20,24,32,40,48,64,128,256)
$icons = @()
foreach ($size in $sizes) {
    $bitmap = [Drawing.Bitmap]::new($size, $size)
    $canvas = [Drawing.Graphics]::FromImage($bitmap)
    $canvas.SmoothingMode = 'AntiAlias'
    $canvas.ScaleTransform($size/32, $size/32)
    $mask = [Drawing.Drawing2D.GraphicsPath]::new()
    $mask.AddArc(0,0,14,14,180,90)
    $mask.AddArc(18,0,14,14,270,90)
    $mask.AddArc(18,18,14,14,0,90)
    $mask.AddArc(0,18,14,14,90,90)
    $mask.CloseFigure()
    $bg = [Drawing.Drawing2D.LinearGradientBrush]::new([Drawing.Point]::new(0,0),[Drawing.Point]::new(18,32),[Drawing.Color]::FromArgb(71,135,253),[Drawing.Color]::FromArgb(38,70,200))
    $canvas.FillPath($bg,$mask)
    $canvas.TranslateTransform(3,2)
    $canvas.ScaleTransform(.82,.82)
    $top=[Drawing.Drawing2D.GraphicsPath]::new()
    $top.AddBezier(3,14,3,13,3.6,12,4.6,11.35)
    $top.AddLine(4.6,11.35,19.6,3.65)
    $top.AddBezier(19.6,3.65,21,3,23,3.8,23,5.8)
    $top.AddLine(23,5.8,23,10.5)
    $top.AddLine(23,10.5,3,21)
    $top.CloseFigure()
    $brush=[Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(154,211,255))
    $canvas.FillPath($brush,$top)
    $mark=[Drawing.Drawing2D.GraphicsPath]::new()
    $mark.AddLine(3,21,23,10.5)
    $mark.AddLine(23,10.5,28.5,13.6)
    $mark.AddBezier(28.5,13.6,30.4,14.6,30.4,17.3,28.5,18.3)
    $mark.AddLine(28.5,18.3,7.3,29.4)
    $mark.AddBezier(7.3,29.4,5.2,30.5,3,29,3,26.8)
    $mark.CloseFigure()
    $canvas.FillPath([Drawing.Brushes]::White,$mark)
    $canvas.FillPolygon($bg,[Drawing.PointF[]]@([Drawing.PointF]::new(10,17.2),[Drawing.PointF]::new(17,18.2),[Drawing.PointF]::new(10,22)))
    $png=[IO.MemoryStream]::new()
    $bitmap.Save($png,[Drawing.Imaging.ImageFormat]::Png)
    $icons+=,($png.ToArray())
    foreach ($object in @($mask,$top,$bg,$brush,$mark,$canvas,$png,$bitmap)) { $object.Dispose() }
}
$writer=[IO.BinaryWriter]::new([IO.File]::Create((Join-Path $PSScriptRoot '..\desktop\workbench.ico')))
try {
    $writer.Write([UInt16]0)
    $writer.Write([UInt16]1)
    $writer.Write([UInt16]$sizes.Length)
    $offset=6+16*$sizes.Length
    for($i=0; $i -lt $sizes.Length; $i++) {
        $writer.Write([byte]($sizes[$i]%256))
        $writer.Write([byte]($sizes[$i]%256))
        $writer.Write([UInt16]0)
        $writer.Write([UInt16]1)
        $writer.Write([UInt16]32)
        $writer.Write([UInt32]$icons[$i].Length)
        $writer.Write([UInt32]$offset)
        $offset+=$icons[$i].Length
    }
    foreach ($icon in $icons) { $writer.Write([byte[]]$icon) }
} finally { $writer.Dispose() }
