// Renders flow-edit/index.html to an MP4, frame by frame, with the built-in soundtrack
// and motion blur (6 sub-frames per frame). Needs Node, Playwright (with Chromium) and ffmpeg.
//   node flow-edit/render.cjs [out.mp4] [--fast]     (--fast skips motion blur)
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

(async () => {
  const args = process.argv.slice(2), blur = args.includes('--fast') ? 0 : 6;
  const out = path.resolve(args.find((a) => !a.startsWith('--')) || path.join(__dirname, 'flow-edit.mp4'));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 900, height: 1100 } });
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto('file://' + path.join(__dirname, 'index.html'));
  await page.waitForFunction(() => window.FlowEdit);
  await page.evaluate(() => window.FlowEdit.ready);
  await page.evaluate(() => window.FlowEdit.stopLive());
  const { duration, fps } = await page.evaluate(() => ({ duration: FlowEdit.duration, fps: FlowEdit.FPS }));

  const wav = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'flow-edit-')), 'sound.wav');
  fs.writeFileSync(wav, Buffer.from(await page.evaluate(() => FlowEdit.renderAudioWav()), 'base64'));

  const ff = spawn('ffmpeg', [
    '-y', '-v', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', '-', '-i', wav,
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '22', '-pix_fmt', 'yuv420p', '-tune', 'film',
    '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', out,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((resolve, reject) => ff.on('close', (c) => (c === 0 ? resolve() : reject(new Error('ffmpeg exited ' + c)))));

  const frames = Math.round(duration * fps);
  for (let f = 0; f < frames; f++) {
    const b64 = await page.evaluate(([t, b]) => { FlowEdit.renderFrame(t, b); return FlowEdit.canvas.toDataURL('image/png').slice(22); }, [f / fps, blur]);
    if (!ff.stdin.write(Buffer.from(b64, 'base64'))) await new Promise((r) => ff.stdin.once('drain', r));
    if (f % 30 === 0) process.stdout.write(`\rframe ${f + 1}/${frames}`);
  }
  ff.stdin.end();
  await done;
  fs.rmSync(path.dirname(wav), { recursive: true, force: true });
  await browser.close();
  console.log(`\nwrote ${out} (${frames} frames, ${duration.toFixed(2)} s)`);
})().catch((e) => { console.error(e); process.exit(1); });
