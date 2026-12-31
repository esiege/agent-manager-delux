import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ reporting: vi.fn(), loops: vi.fn(), tasks: vi.fn() }));
vi.mock('../src/lib/api', () => ({ api }));

describe('loadExportData', () => {
  let load: typeof import('../src/lib/exportData');
  beforeEach(async () => {
    vi.resetModules();
    api.reporting.mockReset().mockResolvedValue({ now: 'x' });
    api.loops.mockReset().mockResolvedValue({ loops: [] });
    api.tasks.mockReset().mockResolvedValue({ tasks: [] });
    load = await import('../src/lib/exportData');
  });

  it('shares one load between the dialog and a download, for a shorter range too', async () => {
    const a = load.loadExportData(30, 0);
    expect(load.loadExportData(30, 1000)).toBe(a);
    expect(load.loadExportData(7, 1000)).toBe(a);
    await a.promise;
    expect(a.done).toBe(load.EXPORT_PARTS);
    expect(api.reporting).toHaveBeenCalledTimes(1);
  });

  it('loads again for a longer range, or once the numbers are old', () => {
    const a = load.loadExportData(30, 0);
    const b = load.loadExportData(90, 1000);
    expect(b).not.toBe(a);
    expect(load.loadExportData(90, 1000 + load.EXPORT_DATA_MS)).not.toBe(b);
  });

  it('goes on without the loops, and tries again after the numbers fail', async () => {
    api.loops.mockRejectedValueOnce(new Error('no'));
    expect((await load.loadExportData(30, 0).promise).loops).toBeNull();
    api.reporting.mockRejectedValueOnce(new Error('down'));
    const failed = load.loadExportData(90, 0);
    await expect(failed.promise).rejects.toThrow('down');
    expect(load.loadExportData(90, 1)).not.toBe(failed);
  });
});
