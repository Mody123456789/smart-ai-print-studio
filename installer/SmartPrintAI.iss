#ifndef AppSourceDir
  #define AppSourceDir "..\dist\SmartPrintStudio"
#endif
#ifndef InstallerBaseName
  #define InstallerBaseName "SmartPrintAI-Setup-2.0.0"
#endif

[Setup]
AppId={{B7D9E4A2-84C1-4E9B-9D3A-5C21F8A04E71}
AppName=Smart AI Print Studio
AppVersion=2.0.0
AppVerName=Smart AI Print Studio 2.0.0
AppPublisher=Smart AI Print Studio
DefaultDirName={autopf}\SmartPrint AI
DefaultGroupName=Smart AI Print Studio
AllowNoIcons=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
WizardStyle=modern
Compression=lzma2/normal
SolidCompression=yes
CloseApplications=force
SetupIconFile=..\assets\branding\logo.ico
UninstallDisplayIcon={app}\SmartPrintStudio.exe
UninstallDisplayName=Smart AI Print Studio
OutputDir=..\dist\installer
OutputBaseFilename={#InstallerBaseName}

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "{#AppSourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Smart AI Print Studio"; Filename: "{app}\SmartPrintStudio.exe"; IconFilename: "{app}\SmartPrintStudio.exe"
Name: "{group}\Uninstall Smart AI Print Studio"; Filename: "{uninstallexe}"
Name: "{autodesktop}\Smart AI Print Studio"; Filename: "{app}\SmartPrintStudio.exe"; IconFilename: "{app}\SmartPrintStudio.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\SmartPrintStudio.exe"; Description: "{cm:LaunchProgram,Smart AI Print Studio}"; Flags: nowait postinstall skipifsilent
