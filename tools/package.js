'use strict';

// Builds a .vsix without needing @vscode/vsce: a VSIX is a zip holding
// extension.vsixmanifest, [Content_Types].xml and the extension under extension/.
// Uses the system `tar` (bsdtar on Windows 10+, macOS and most Linux) to write the zip.
// Usage: node tools/package.js [--personal]
// --personal takes the sounds from personal/sounds/ (not in the repository) instead of media/.
// Never publish that build. It keeps its own publisher ID, so it does not mix with the published one.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const files = ['package.json', 'extension.js', 'overlay.js', 'editorOverlay.js', 'watch-children.ps1', 'README.md', 'LICENSE'];
const mediaDir = path.join(root, 'media');
const personal = process.argv.includes('--personal');
if (personal) {
  pkg.publisher = 'local-dev';
}
const soundsDir = personal ? path.join(root, 'personal', 'sounds') : mediaDir;

const stage = path.join(root, 'build', 'vsix');
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(path.join(stage, 'extension', 'media', 'images'), { recursive: true });

for (const file of files) {
  fs.copyFileSync(path.join(root, file), path.join(stage, 'extension', file));
}
if (personal) {
  fs.writeFileSync(path.join(stage, 'extension', 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
}
for (const file of fs.readdirSync(soundsDir).filter((f) => f.endsWith('.wav'))) {
  fs.copyFileSync(path.join(soundsDir, file), path.join(stage, 'extension', 'media', file));
}
fs.copyFileSync(path.join(root, pkg.icon), path.join(stage, 'extension', pkg.icon));
const imagesDir = path.join(mediaDir, 'images');
const captionsDir = path.join(mediaDir, 'images', 'textonly');
if (fs.existsSync(captionsDir)) {
  fs.mkdirSync(path.join(stage, 'extension', 'media', 'images', 'textonly'), { recursive: true });
  for (const file of fs.readdirSync(captionsDir).filter((f) => f.endsWith('.webp'))) {
    fs.copyFileSync(path.join(captionsDir, file), path.join(stage, 'extension', 'media', 'images', 'textonly', file));
  }
}
if (fs.existsSync(imagesDir)) {
  for (const file of fs.readdirSync(imagesDir).filter((f) => f.endsWith('.png'))) {
    fs.copyFileSync(path.join(imagesDir, file), path.join(stage, 'extension', 'media', 'images', file));
  }
}

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

fs.writeFileSync(
  path.join(stage, 'extension.vsixmanifest'),
  `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${xml(pkg.name)}" Version="${xml(pkg.version)}" Publisher="${xml(pkg.publisher)}" />
    <DisplayName>${xml(pkg.displayName)}</DisplayName>
    <Description xml:space="preserve">${xml(pkg.description)}</Description>
    <Tags>${xml(pkg.keywords.join(','))}</Tags>
    <Categories>${xml(pkg.categories.join(','))}</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Icon>extension/${xml(pkg.icon)}</Icon>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${xml(pkg.engines.vscode)}" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="${xml(pkg.extensionKind.join(','))}" />
      <Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value="" />
      <Property Id="Microsoft.VisualStudio.Services.Links.Source" Value="${xml(pkg.repository.url)}" />
      <Property Id="Microsoft.VisualStudio.Services.Links.Support" Value="${xml(pkg.bugs.url)}" />
      <Property Id="Microsoft.VisualStudio.Services.Branding.Color" Value="${xml(pkg.galleryBanner.color)}" />
      <Property Id="Microsoft.VisualStudio.Services.Branding.Theme" Value="${xml(pkg.galleryBanner.theme)}" />
      <Property Id="Microsoft.VisualStudio.Services.GitHubFlavoredMarkdown" Value="true" />
      <Property Id="Microsoft.VisualStudio.Services.Content.Pricing" Value="Free" />
    </Properties>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="extension/${xml(pkg.icon)}" Addressable="true" />
  </Assets>
</PackageManifest>
`
);

fs.writeFileSync(
  path.join(stage, '[Content_Types].xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".json" ContentType="application/json" />
  <Default Extension=".js" ContentType="application/javascript" />
  <Default Extension=".md" ContentType="text/markdown" />
  <Default Extension=".wav" ContentType="audio/wav" />
  <Default Extension=".png" ContentType="image/png" />
  <Default Extension=".webp" ContentType="image/webp" />
  <Default Extension=".ps1" ContentType="text/plain" />
  <Default Extension=".vsixmanifest" ContentType="text/xml" />
  <Override PartName="/extension/LICENSE" ContentType="text/plain" />
</Types>
`
);

const out = path.join(root, `${pkg.name}-${pkg.version}${personal ? '-personal' : ''}.vsix`);
fs.rmSync(out, { force: true });
// "--format zip" makes bsdtar write a zip archive whatever the file extension.
// On Windows, use the built-in bsdtar explicitly: Git Bash puts GNU tar (no zip support) first in PATH.
const tar =
  process.platform === 'win32'
    ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
    : 'tar';
execFileSync(tar, ['--format', 'zip', '-c', '-f', out, '-C', stage, 'extension.vsixmanifest', '[Content_Types].xml', 'extension'], {
  stdio: 'inherit',
});
console.log(`Created ${path.relative(process.cwd(), out) || out}`);
