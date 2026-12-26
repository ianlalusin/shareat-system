/** T-791 - no upload buttons on any page, and a picture never opens outside the app. Source-reading. */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..', 'src');
function walk(dir: string): Array<{ path: string; text: string }> {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    if (!/\.tsx?$/.test(name)) return [];
    return [{ path: relative(SRC, full).split(sep).join('/'), text: readFileSync(full, 'utf8') }];
  });
}
const files = walk(SRC);
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');

const WORDS = String.raw`(?:Upload|Add|Change|Choose|Attach|Save|Replace|Remove)\s[^<>{}"'\n]{0,30}?(?:photo|picture|image|certificate)`;
const CONTROL = [
  new RegExp(String.raw`<(?:Button|SubmitButton|button|ActionButton|summary)\b(?:[^<>]|=>)*>\s*(?:\+\s*)?${WORDS}`, 'i'),
  new RegExp(String.raw`\b(?:trigger|triggerLabel|aria-label|saveLabel)=\{?["'\x60](?:\+\s*)?${WORDS}`, 'i'),
  new RegExp(String.raw`\btrigger=\{[^}]*["']${WORDS}`, 'i'),
];
const hasUploadButton = (text: string) => CONTROL.some((re) => re.test(code(text)));
const opensOutside = (text: string) => /window\.open\(|href=\{?\s*["'\x60][^"'\x60\n]*\/files\//.test(code(text));

describe('no upload button', () => {
  it('the rule sees the buttons this task removed', () => {
    for (const bad of [
      '<SubmitButton variant="primary">\n  Save photo\n</SubmitButton>',
      '<FormModal trigger={photo ? \'Change photo\' : \'Add photo\'}>',
      'triggerLabel="Change photo"',
      '<SubmitButton variant="secondary">Attach certificate</SubmitButton>',
      '<Button onClick={() => go()}>Upload the receipt photo</Button>',
    ]) expect(hasUploadButton(bad), bad).toBe(true);
    expect(hasUploadButton('<PhotoUpload label="Banner image" />')).toBe(false);
  });

  it('no page under app/ has one', () => {
    expect(files.filter((f) => f.path.startsWith('app/') && hasUploadButton(f.text)).map((f) => f.path)).toEqual([]);
  });
});

describe('a picture opens inside the app', () => {
  it('the rule sees a new-tab link', () => {
    expect(opensOutside('<a href={`/files/${id}`} target="_blank">scan</a>')).toBe(true);
    expect(opensOutside('window.open(url)')).toBe(true);
    expect(opensOutside('<img src={`/files/${id}`} />')).toBe(false);
  });

  it('only the full-size view links to a file or opens a window', () => {
    expect(files.filter((f) => f.path !== 'components/upload/Lightbox.tsx' && opensOutside(f.text)).map((f) => f.path)).toEqual([]);
  });
});

describe('the three pages whose photo saves by itself', () => {
  it.each([
    ['app/menu/items/[id]/page.tsx', 'setItemPhotoAction', 'removeItemPhotoAction'],
    ['app/staff/[employmentId]/page.tsx', 'setStaffPhotoAction', 'canRemovePhoto ? removeStaffPhotoAction : undefined'],
    ['app/attendance/leave/page.tsx', 'attachLeaveDocumentAction', null],
  ])('%s', (path, action, remove) => {
    const text = files.find((f) => f.path === path)!.text;
    expect(text).toContain(`autoSave={{ action: ${action}`);
    if (remove) expect(text).toContain(`remove: ${remove}`);
  });
});
