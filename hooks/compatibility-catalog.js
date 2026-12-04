// Hook modules can import code only; JSON imports are rejected by the host loader.
export const catalog = {
  schema: 1,
  adapters: [{
    id: 'composer_2_1_322',
    client_versions: ['2.1.322', '2.1.330'],
    entry: 'hooks/register.tsx',
    typecheck: 'tsconfig/claude-2.1.322.json',
    draft_recovery: 'host',
    types_revision: 'e791a1c41eee7504672a109fd6eb66b11566b8a1',
    types_sha256: '7afdda2e6a7a40e2e8d12e77ab98129df6e45f460545da9cfec1fda783d488f0',
  }, {
    id: 'composer_2_1_334',
    client_versions: ['2.1.334'],
    entry: 'hooks/register.tsx',
    typecheck: 'tsconfig/claude-2.1.334.json',
    draft_recovery: 'host',
    types_revision: '7b7ce75d2c64d7ec3d4119baaefa92e85bb5b38e',
    types_sha256: 'e3c63c1be4c2b05577fc2f9c6d51137fed246760835f5cc568db3df3b5deb7e3',
  }],
};
