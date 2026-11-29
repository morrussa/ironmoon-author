[CmdletBinding()]
param([string]$Project, [int]$SourceMap, [string]$Namespace, [string]$Scenario, [string]$EventTest)
throw 'The reference runtime has no Defold renderer. Connect your game for graphical Playtest, or run npm run example --prefix editor for the Lua event example.'
