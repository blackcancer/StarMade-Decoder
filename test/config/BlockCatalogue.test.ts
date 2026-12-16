/** @fileoverview Read-only historical block resolution across installed and in-memory catalogues. */
import { installationDir, itInstallation } from '../helpers/installation.js';
import { createTagFactories, streamGeometry } from '../../src/index.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BlockCatalogue,
  BlockConfig,
  BlockDefinition,
  SMToolConfig,
  createSmd3V2Styles,
} from '../../src/index.js';

describe('BlockCatalogue', () => {
  const block = (id: number, xmlTypeName: string) =>
    BlockDefinition.create({ id, xmlTypeName, name: xmlTypeName });
  it('keeps current IDs and names authoritative, including deprecated definitions and aliases', () => {
    const current = BlockConfig.fromBlocks([
      block(5, 'HULL'),
      block(2, 'POWER').with({ isDeprecated: true }),
      block(44, 'DAMAGE_PULSE_MODULE'),
      block(45, 'PUNCH-THROUGH_EFFECT_MODULE'),
    ]);
    const old = BlockConfig.fromBlocks([
      block(5, 'OTHER'),
      block(6, 'HULL'),
      block(2, 'POWER'),
      block(417, 'DAMAGE_PULSE_MODULE_0'),
      block(423, 'PUNCH_THROUGH_EFFECT_MODULE'),
      block(177, 'LOCK_BOX'),
    ]);
    const view = current.withHistory(old);
    assert.equal(view.resolveReference(5).status, 'active');
    assert.equal(view.resolveReference('power').status, 'deprecated');
    assert.equal(view.getById(2), current.getById(2));
    assert.equal(view.resolveReference('OTHER').block, null);
    assert.equal(view.resolveReference(6).status, 'unknown');
    assert.equal(view.getById(417), undefined);
    assert.equal(view.getById(423), undefined);
    assert.equal(view.getByTypeName(' lock_box '), old.getById(177));
    assert.equal(view.resolveReference('177').status, 'retired');
    assert.equal(view.resolveReference('177XYZ').block, null);
    assert.equal(view.resolveReference('nope').id, null);
    assert.equal(view.resolveReference(999).name, 'block#999');
    assert.equal(view.getElementInfoById(999), undefined);
    assert.equal([...view].length, 5);
    assert.equal(current.size, 4);
    assert.equal(current.getById(177), undefined);
    assert.ok(!current.toXml().includes('LOCK_BOX'));
    assert.ok(!('saveAll' in view));
  });

  it('does not infer aliases from arbitrary punctuation, reused keys or reassigned stock IDs', () => {
    const current = BlockConfig.fromBlocks([block(42, 'LIVE')]);
    const old = BlockConfig.fromBlocks([
      block(417, 'DAMAGE_PULSE_MODULE_0'),
      block(50, 'EXTRA_0'),
      block(51, 'HIST'),
    ]);
    const view = new BlockCatalogue(
      current,
      old,
      new Map([
        ['DAMAGE_PULSE_MODULE', 77],
        ['OLD', 42],
      ]),
    );
    assert.equal(view.getById(417), undefined);
    assert.equal(view.getByTypeName('EXTRA'), undefined);
    assert.equal(view.resolveReference('HIST').typeName, 'HIST');
    assert.equal(view.resolveReference('OLD').id, null);
    assert.equal(view.resolveReference(NaN).id, null);
    assert.equal(view.resolveReference('LIVE').typeName, 'LIVE');
  });

  it('loads the optional backup, recognizes exact historical keys and preserves render metadata', () => {
    const root = fs.mkdtempSync(join(tmpdir(), 'decoder-history-'));
    try {
      const cfg = SMToolConfig.fromData({ starmadeDir: root });
      const dir = cfg.paths.dataConfig;
      fs.mkdirSync(join(dir, 'BACKUP'), { recursive: true });
      fs.writeFileSync(
        join(dir, 'BlockTypes.properties'),
        [
          'DAMAGE_PULSE_COMPUTER=416',
          'DAMAGE_PULSE_MODULE=417',
          'PUNCH_THROUGH_EFFECT_COMPUTER=422',
          'PUNCH_THROUGH_EFFECT_MODULE=423',
          'ION_EFFECT_MODULE=467',
          'CHAIR=287',
          'HULL=5',
          'CUSTOM=91',
        ].join('\n'),
      );
      fs.writeFileSync(join(dir, 'BlockConfig.xml'), '<Config><Block name="Hull" type="HULL"/></Config>');
      fs.mkdirSync(cfg.paths.custom.blockConfig, { recursive: true });
      fs.writeFileSync(
        join(cfg.paths.custom.blockConfig, 'BlockConfigImport.xml'),
        '<Config><Block name="Override" type="91"/></Config>',
      );
      assert.equal(BlockConfig.loadWithHistory(cfg).resolveReference(467).status, 'unknown');
      const backup = join(dir, 'BACKUP', 'BlockConfig.xml');
      const rows = [
        'DAMAGE_PULSE_COMPUTER_0',
        'DAMAGE_PULSE_MODULE_0',
        'PUNCH-THROUGH_EFFECT_COMPUTER',
        'PUNCH-THROUGH_EFFECT_MODULE',
        'ION_EFFECT_MODULE',
        'CUSTOM',
        'HULL',
        'NOT_MAPPED',
        '123',
      ];
      const xml =
        '<Config>' +
        rows
          .map(
            (key) => `<Block type="${key}" name="Old ${key}" textureId="41,42"><BlockStyle>2</BlockStyle></Block>`,
          )
          .join('') +
        '</Config>';
      fs.writeFileSync(backup, xml);
      const view = BlockConfig.loadWithHistory(cfg);
      assert.equal(view.getById(5)?.name, 'Hull');
      assert.equal(view.getById(91)?.name, 'Override');
      assert.equal(view.getById(123), undefined);
      assert.equal(view.resolveReference(287).typeName, 'CHAIR');
      assert.equal(view.resolveReference('chair').id, 287);
      assert.equal(view.resolveReference(287).status, 'unknown');
      assert.equal(view.resolveReference('CHAIR').block, null);
      for (const [i, id] of [416, 417, 422, 423, 467].entries()) {
        const ref = view.resolveReference(id);
        assert.equal(ref.status, 'retired');
        assert.equal(view.getByTypeName(rows[i]), ref.block);
        assert.equal(view.getByTypeName(ref.typeName), ref.block);
        assert.equal(ref.name, 'Old ' + rows[i]);
        assert.deepEqual(view.getElementInfoById(id)?.block.textureIds, [41, 42]);
      }
      assert.equal(view.getByTypeName('damage_pulse_module')?.id, 417);
      assert.equal(view.getByTypeName('PUNCH_THROUGH_EFFECT_MODULE')?.id, 423);
      assert.equal(createSmd3V2Styles(view)[417], 2);
      assert.equal([...view].length, 7);
      assert.equal(BlockConfig.load(cfg).size, 2);
      fs.appendFileSync(join(dir, 'BlockTypes.properties'), '\nDAMAGE_PULSE_MODULE_0=99');
      const conflict = BlockConfig.loadWithHistory(cfg);
      assert.equal(conflict.getById(417), undefined);
      assert.equal(conflict.getByTypeName('DAMAGE_PULSE_MODULE'), undefined);
      assert.equal(fs.readFileSync(backup, 'utf8'), xml);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

itInstallation(
  'resolves installed Trading Guild geometry with the optional historical catalogue',
  async function () {
    this.timeout(120000);
    const config = SMToolConfig.fromData({ starmadeDir: installationDir });
    const catalogue = BlockConfig.loadWithHistory(config);
    const segmentOptions = { v2Styles: createSmd3V2Styles(catalogue) };
    const path = join(installationDir, 'server-database/world0/npcFactions/Trading Guild/blueprints');
    for (const [plan, total, types] of [
      ['B110-11', 1148, 53],
      ['B190-21', 42840, 163],
    ] as const) {
      const ids = new Set<number>();
      const retired = new Map<number, number>();
      let count = 0,
        complete = false;
      for await (const event of streamGeometry(join(path, plan), {
        segmentOptions,
        tagFactories: createTagFactories(),
      })) {
        if (event.kind === 'end') complete = event.status === 'complete';
        if (event.kind !== 'segment') continue;
        for (const word of event.words) {
          const id = word & 8191;
          if (!id) continue;
          count++;
          ids.add(id);
          const ref = catalogue.resolveReference(id);
          assert.equal(ref.block?.id, id);
          if (ref.status === 'retired') retired.set(id, (retired.get(id) ?? 0) + 1);
        }
      }
      assert.ok(complete);
      assert.equal(count, total);
      assert.equal(ids.size, types);
      for (const id of ids) assert.equal(catalogue.getElementInfoById(id)?.identity.id, id);
      assert.deepEqual(
        Object.fromEntries(retired),
        plan === 'B110-11'
          ? {}
          : { 40: 11, 335: 20, 417: 1, 420: 1, 421: 225, 422: 3, 423: 806, 466: 1, 467: 1902 },
      );
    }
  },
);
