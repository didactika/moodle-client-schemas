import fs from 'fs';
import os from 'os';
import path from 'path';
import {
    prepareExtractionRuntime,
    disposeExtractionRuntime
} from '../../../../src/webservice-extractor/adapter/extraction-runtime';

describe('Unit Test: ephemeral extraction runtime', () => {
    const runtimes: Awaited<ReturnType<typeof prepareExtractionRuntime>>[] = [];

    afterEach(async () => {
        for (const runtime of runtimes.splice(0)) {
            await disposeExtractionRuntime(runtime);
        }
    });

    it('creates a private scratch directory holding only the PHP dataroot', async () => {
        const runtime = await prepareExtractionRuntime();
        runtimes.push(runtime);

        expect(path.dirname(runtime.workDir)).toBe(path.resolve(os.tmpdir()));
        expect(runtime.dataroot).toBe(path.join(runtime.workDir, 'dataroot'));
        expect(fs.readdirSync(runtime.workDir)).toEqual(['dataroot']);
    });

    it('gives every run its own scratch directory', async () => {
        const first = await prepareExtractionRuntime();
        const second = await prepareExtractionRuntime();
        runtimes.push(first, second);

        expect(first.workDir).not.toBe(second.workDir);
    });

    it('removes the scratch directory on disposal, and accepts a runtime that was never prepared', async () => {
        const runtime = await prepareExtractionRuntime();
        fs.writeFileSync(path.join(runtime.dataroot, 'cache.txt'), 'scratch');

        await disposeExtractionRuntime(runtime);

        expect(fs.existsSync(runtime.workDir)).toBe(false);
        await expect(disposeExtractionRuntime(null)).resolves.toBeUndefined();
    });
});
