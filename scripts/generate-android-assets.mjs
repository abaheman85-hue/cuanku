/**
 * Menyesuaikan ikon & splash Android agar memakai maskot Cuan di atas kuning
 * mentega yang sama dengan web. Jalankan: npm run icons:android
 */
import { readdir, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = dirname(fileURLToPath(import.meta.url));
const resDir = join(root, '..', 'android', 'app', 'src', 'main', 'res');
const mascot = join(root, '..', 'src', 'assets', 'mascot-coin.png');
const BACKGROUND = '#FFE76A';

async function makeImage(outputPath, size, fill = 0.78) {
  await mkdir(dirname(outputPath), { recursive: true });
  const content = Math.round(size * fill);
  const layer = await sharp(mascot)
    .resize(content, content, { fit: 'inside' })
    .png()
    .toBuffer();
  await sharp({
    create: { width: size, height: size, channels: 4, background: BACKGROUND },
  })
    .composite([{ input: layer, gravity: 'center' }])
    .png({ compressionLevel: 9 })
    .toFile(outputPath);
}

// Ikon launcher (kotak & bulat) per densitas
const densities = [
  ['mdpi', 48],
  ['hdpi', 72],
  ['xhdpi', 96],
  ['xxhdpi', 144],
  ['xxxhdpi', 192],
];

for (const [density, size] of densities) {
  const dir = join(resDir, `mipmap-${density}`);
  await makeImage(join(dir, 'ic_launcher.png'), size, 0.82);
  await makeImage(join(dir, 'ic_launcher_round.png'), size, 0.76);
  await makeImage(join(dir, 'ic_launcher_foreground.png'), Math.round(size * 1.33), 0.62);
}

await makeImage(join(resDir, 'drawable', 'splash.png'), 480, 0.5);

const splashDirs = (await readdir(resDir)).filter((name) => name.startsWith('drawable-'));
for (const dirName of splashDirs) {
  const scale = dirName.includes('xxxhdpi')
    ? 2
    : dirName.includes('xxhdpi')
      ? 1.6
      : dirName.includes('xhdpi')
        ? 1.4
        : dirName.includes('hdpi')
          ? 1.2
          : 1;
  await makeImage(join(resDir, dirName, 'splash.png'), Math.round(480 * scale), 0.42);
}

console.log('Selesai menyesuaikan ikon & splash Android.');
