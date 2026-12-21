// 将 Rust 外壳 release 产物复制为 dist/12306-gui.exe，并嵌入 PE 文件图标与版本信息
import * as ResEdit from 'resedit';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const source = join(root, 'gui', 'shell', 'target', 'release', 'gui-shell.exe');
const destDir = join(root, 'dist');
const dest = join(destDir, '12306-gui.exe');
const iconPath = join(root, 'gui', 'shell', 'assets', 'app.ico');

const pkg = JSON.parse(await readFile(join(root, 'gui', 'package.json'), 'utf8'));
const version = String(pkg.version || '0.0.0');

await mkdir(destDir, { recursive: true });
await copyFile(source, dest);

// 使用 resedit 修改 PE 资源：图标组（ID 1, en-US）+ VERSIONINFO
const exeData = await readFile(dest);
const exe = ResEdit.NtExecutable.from(exeData, { ignoreCert: true });
const res = ResEdit.NtExecutableResource.from(exe);

const iconFile = ResEdit.Data.IconFile.from(await readFile(iconPath));
ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
    res.entries,
    1,
    1033,
    iconFile.icons.map((item) => item.data)
);

const viList = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
const vi = viList.length > 0 ? viList[0] : ResEdit.Resource.VersionInfo.createEmpty();
const parts = version.split('.').map((x) => parseInt(x, 10) || 0);
while (parts.length < 4) parts.push(0);
vi.setFileVersion(parts[0], parts[1], parts[2], parts[3], 1033);
vi.setProductVersion(parts[0], parts[1], parts[2], parts[3], 1033);
vi.setStringValues(
    { lang: 1033, codepage: 1200 },
    {
        FileDescription: '12306 火车票查询',
        ProductName: '12306 查票',
        FileVersion: version,
        ProductVersion: version,
        InternalName: '12306-gui',
        OriginalFilename: '12306-gui.exe',
        CompanyName: '12306-gui',
        LegalCopyright: 'MIT License',
        Comments: '12306 ticket search desktop GUI (local web + Rust tray shell)',
    }
);
vi.outputToResourceEntries(res.entries);
res.outputResource(exe);
await writeFile(dest, Buffer.from(exe.generate()));

const s = await stat(dest);
console.log(`已输出 ${dest}（${(s.size / 1024).toFixed(1)} KB），已嵌入图标与版本信息 ${version}`);
