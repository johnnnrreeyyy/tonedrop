import fs from 'node:fs/promises';
import path from 'node:path';

export const JOB_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FIELDS = [
  'id', 'url', 'format', 'quality', 'selectedImageUrl', 'imageIndex', 'cacheKey', 'background',
  'status', 'stage', 'progress', 'title', 'ext', 'error', 'createdAt', 'finishedAt', 'fileSize',
  'downloadedBytes', 'totalBytes', 'hasVideo', 'hasAudio', 'watermarkFree', 'restricted', 'restriction',
];

export function createJobStore(root) {
  const journal = path.join(root, '.jobs');
  const writes = new Map();
  const lastSaved = new Map();
  const fileFor = (id) => path.join(journal, `${id}.json`);

  function serialize(id, write) {
    const previous = writes.get(id) || Promise.resolve();
    const operation = previous.catch(() => {}).then(write);
    writes.set(id, operation);
    return operation.finally(() => {
      if (writes.get(id) === operation) writes.delete(id);
    });
  }

  function save(job) {
    const record = Object.fromEntries(FIELDS.map((field) => [field, job[field]]));
    if (job.file) record.filename = path.basename(job.file);
    const data = JSON.stringify(record);
    return serialize(job.id, async () => {
      if (lastSaved.get(job.id) === data) return;
      await fs.mkdir(journal, { recursive: true });
      const target = fileFor(job.id);
      await fs.writeFile(`${target}.tmp`, data);
      await fs.rename(`${target}.tmp`, target);
      lastSaved.set(job.id, data);
    });
  }

  async function load() {
    await fs.mkdir(journal, { recursive: true });
    const records = [];
    for (const filename of await fs.readdir(journal)) {
      const id = filename.slice(0, -5);
      if (!filename.endsWith('.json') || !JOB_ID_PATTERN.test(id)) continue;
      try {
        const record = JSON.parse(await fs.readFile(fileFor(id), 'utf8'));
        if (record.id !== id || !record.url || !record.createdAt) continue;
        const dir = path.join(root, id);
        const file = record.filename && path.basename(record.filename) === record.filename
          ? path.join(dir, record.filename) : null;
        const job = { ...record, dir, file };
        records.push(job);
      } catch (err) {
        console.warn(`Could not restore job ${id}:`, err.message);
      }
    }
    return records;
  }

  function remove(id) {
    return serialize(id, async () => {
      await fs.rm(fileFor(id), { force: true });
      await fs.rm(`${fileFor(id)}.tmp`, { force: true });
      lastSaved.delete(id);
    });
  }

  return { save, load, remove };
}
