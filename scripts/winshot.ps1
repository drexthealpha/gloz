# Captures one desktop window by its title, even when other windows cover it (PrintWindow).
# Reads output paths on stdin, one per line; writes each capture as PNG and answers "ok" (or "none").
param([string]$title)
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System; using System.Runtime.InteropServices;
public class WinShot {
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  public struct RECT { public int L, T, R, B; }
}
"@
while ($null -ne ($out = [Console]::In.ReadLine())) {
  $p = Get-Process | Where-Object { $_.MainWindowTitle -eq $title } | Select-Object -First 1
  if (-not $p) { [Console]::Out.WriteLine('none'); [Console]::Out.Flush(); continue }
  $h = $p.MainWindowHandle
  $r = New-Object WinShot+RECT; [WinShot]::GetWindowRect($h, [ref]$r) | Out-Null
  $bmp = New-Object System.Drawing.Bitmap ($r.R - $r.L), ($r.B - $r.T)
  $g = [System.Drawing.Graphics]::FromImage($bmp); $dc = $g.GetHdc()
  [WinShot]::PrintWindow($h, $dc, 2) | Out-Null
  $g.ReleaseHdc($dc); $g.Dispose(); $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
  [Console]::Out.WriteLine('ok'); [Console]::Out.Flush()
}
