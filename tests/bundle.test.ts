import JSZip from 'jszip';
import * as fs from 'fs';
import * as path from 'path';
import { TFile } from './mocks/obsidian';
import { BundleConverter } from '../src/bundle';
import { isTextBundleCompliant } from '../src/utils';

jest.mock('../src/pdf', () => ({ extractPdfText: async () => '' }));

function fakeApp(initial: ArrayBuffer) {
  let data = initial;
  const vault = {
    readBinary: async () => data,
    modifyBinary: async (_file: unknown, d: ArrayBuffer) => {
      data = d;
    },
  };
  return { app: { vault } as never, current: () => data };
}

describe('Standardizing a new folder archive in place', () => {
  it('converts the fixture folder archive to text.md + assets/ and keeps the search index', async () => {
    const buf = fs.readFileSync(path.join(__dirname, 'fixtures', 'Test.textpack'));
    const { app, current } = fakeApp(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
    const converter = new BundleConverter(app);
    const file = new TFile('Test.textpack') as never;

    expect(await converter.standardizeTextpack(file)).toBe(true);
    const zip = await JSZip.loadAsync(current());
    const files = Object.keys(zip.files).filter((p) => !zip.files[p].dir);
    expect(isTextBundleCompliant(files)).toBe(true);
    expect(files).toContain('text.md');

    const index = JSON.parse(await zip.files['_search_index.json'].async('string'));
    expect(Object.keys(index)).toContain('text.md');
    expect(Object.keys(index).every((p) => p === 'text.md' || p.startsWith('assets/'))).toBe(true);

    const info = JSON.parse(await zip.files['info.json'].async('string'));
    expect(info['com.obsidian.textpack'].originalTextName).toBe('README.md');

    // a second run changes nothing
    expect(await converter.standardizeTextpack(file)).toBe(false);
  });
});
