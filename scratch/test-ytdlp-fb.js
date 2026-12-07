import { spawn } from 'node:child_process';
import path from 'node:path';

const url = 'https://www.facebook.com/share/p/1QxhXsLrPB/';
console.log('Testing yt-dlp on:', url);

const child = spawn('yt-dlp', [
  '--no-playlist',
  '--no-warnings',
  '--skip-download',
  '--print', '%(title)s',
  '--print', '%(ext)s',
  '--print', '%(duration)s',
  '--print', '%(thumbnail)s',
  '--',
  url,
], { windowsHide: true });

let stdout = '';
let stderr = '';
child.stdout.on('data', (d) => stdout += d);
child.stderr.on('data', (d) => stderr += d);
child.on('close', (code) => {
  console.log('Exit code:', code);
  console.log('STDOUT:\n', stdout);
  console.log('STDERR:\n', stderr);
});
