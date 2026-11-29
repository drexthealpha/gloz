# Records the voice-command test files: the Windows speech voice saying each phrase, as 16 kHz 16-bit mono WAV.
#   powershell -File eval/voice-make.ps1     writes eval/voice/*.wav
Add-Type -AssemblyName System.Speech
$dir = Join-Path $PSScriptRoot 'voice'
$phrases = [ordered]@{ 'send' = 'Send.'; 'another' = 'Another.'; 'next' = 'Next.'; 'skip' = 'Skip.'; 'undo' = 'Undo.'; 'say' = 'Say yes, three PM.' }
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo 16000, ([System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen), ([System.Speech.AudioFormat.AudioChannel]::Mono)
foreach ($k in $phrases.Keys) {
  $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $s.SetOutputToWaveFile((Join-Path $dir "$k.wav"), $fmt)
  $s.Speak($phrases[$k]); $s.Dispose()
}
