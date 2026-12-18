import test from 'node:test';
import assert from 'node:assert/strict';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

test('the real plugin button releases one original only with synthetic fixture qualification', async t => {
  const root = await mkdtemp(join(tmpdir(), 'savior-send-once-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  for (const directory of ['hooks', 'src']) await cp(new URL(`../${directory}`, import.meta.url), join(root, directory), {recursive:true});
  await mkdir(join(root, '.claude-plugin'));
  await cp(new URL('../.claude-plugin/plugin.json', import.meta.url), join(root, '.claude-plugin/plugin.json'));
  // This temporary fixture exercises wiring, never qualifies a release.
  const catalog = join(root, 'hooks/compatibility-catalog.js');
  await writeFile(catalog, (await readFile(catalog, 'utf8')).replaceAll("send_once: 'unqualified'", "send_once: 'qualified'"));
  await writeFile(join(root, 'send-once.test.ts'), `
import {test, expect} from 'claude-code/testing';

for (const draft of ['synthetic original', '', 'newer draft']) {
  test('send-once preserves draft and delivery: ' + draft, async ($, on) => {
    on('session.version', () => ({value:{version:'2.1.337'}}));
    on('session.id', () => ({value:'synthetic-session'}));
    on('process.run', () => ({value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:1,stdout:JSON.stringify({version:1,status:'error',code:'model_unavailable'}),stderr:''}}));
    on('ui.invalidate', () => ({value:undefined}));
    on('ui.open', () => ({value:{isPlaced:true}}));
    on('prompt.read', () => ({value:{text:draft,cursor:0}}));
    on('prompt.fill', () => {throw Error('must not change the composer');});
    let deliveries = 0;
    on('prompt.submit', ($, e) => {
      deliveries++;
      expect(e.text).toBe('synthetic original');
      expect(e.origin.kind).toBe('plugin');
      return {text:e.text};
    });
    expect(await $.prompt.submit({text:'synthetic original',origin:{kind:'composer'},wait:false})).toHaveProperty('drop');
    await $.command.run({command:'savior',args:'',origin:{kind:'composer'},presentation:{isFullscreen:true,columns:80}});
    const ui = await $.ui.mount({plugin:'savior',surface:'terminal',component:'Pane',requestId:'savior',props:{title:'local replacement',isFocused:true,bodyColumns:80,placement:'inline',scroll:{offset:0,bodyRows:30},view:{}}});
    await ui.press({key:'send-original-once'});
    expect(deliveries).toBe(draft === 'newer draft' ? 0 : 1);
    await ui.redraw();
    expect(await ui.find({key:'send-original-once'})).toBeUndefined();
  });
}
`);
  const binary = process.env.SAVIOR_CLAUDE_BINARY || 'claude';
  const result = spawnSync(binary, ['plugin', 'test', root], {encoding:'utf8', timeout:60000});
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});
