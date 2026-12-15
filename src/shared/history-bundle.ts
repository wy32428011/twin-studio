import { z } from 'zod';

const archivePath = z.string().min(1).max(2048).refine(
  (path) => !path.includes('\\') && !path.startsWith('/') && !/^[a-z]:/i.test(path) &&
    !path.includes('\0') && path.split('/').every((part) => part !== '' && part !== '.' && part !== '..'),
  '历史包路径无效'
);

export const HistoryBundleManifestSchema = z.object({
  format: z.literal('twin-studio/history-bundle'),
  schemaVersion: z.literal(1),
  projectId: z.string().uuid(),
  sceneId: z.string().uuid(),
  startUtcMs: z.number().int().safe(),
  endUtcMsExclusive: z.number().int().safe(),
  createdAt: z.string().refine((value) => Number.isFinite(Date.parse(value)), '历史包创建时间无效'),
  fidelity: z.enum(['full', 'device-data-only']),
  minViewerRuntime: z.number().int().positive().safe().optional(),
  coverageStatus: z.enum(['verified', 'partial', 'unknown']),
  coverage: z.array(z.object({ startUtcMs: z.number().int().safe(), endUtcMsExclusive: z.number().int().safe() }).strict()).max(50_000),
  gaps: z.array(z.object({ startUtcMs: z.number().int().safe(), endUtcMsExclusive: z.number().int().safe() }).strict()).max(50_000),
  eventsPath: z.literal('events.json'),
  checkpointsPath: z.literal('checkpoints.json'),
  versionsPath: z.literal('versions.json'),
  files: z.array(z.object({
    path: archivePath,
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    size: z.number().int().nonnegative().safe()
  }).strict()).min(3).max(50_000)
}).strict().superRefine((manifest, context) => {
  if (manifest.startUtcMs >= manifest.endUtcMsExclusive) {
    context.addIssue({ code: 'custom', message: '历史包时间范围无效' });
  }
  for (const range of [...manifest.coverage, ...manifest.gaps]) {
    if (range.startUtcMs < manifest.startUtcMs || range.endUtcMsExclusive > manifest.endUtcMsExclusive || range.startUtcMs >= range.endUtcMsExclusive) {
      context.addIssue({ code: 'custom', message: '历史包覆盖区间无效' });
    }
  }
  if (manifest.coverageStatus === 'unknown' && manifest.coverage.length > 0) {
    context.addIssue({ code: 'custom', message: '覆盖未知时不能声明完整区间' });
  }
  const paths = new Set(manifest.files.map((file) => file.path));
  if (paths.size !== manifest.files.length || !['events.json', 'checkpoints.json', 'versions.json'].every((path) => paths.has(path))) {
    context.addIssue({ code: 'custom', message: '历史包文件列表缺失或包含重复路径' });
  }
  for (const file of manifest.files) {
    if (!['events.json', 'checkpoints.json', 'versions.json'].includes(file.path) &&
        !/^versions\/[0-9a-f-]{36}\/assets\/packages\/[0-9a-f-]{36}\//i.test(file.path)) {
      context.addIssue({ code: 'custom', message: `历史包包含不允许的路径：${file.path}` });
    }
  }
});

export type HistoryBundleManifest = z.infer<typeof HistoryBundleManifestSchema>;
export const HISTORY_BUNDLE_MANIFEST = 'history-manifest.json';
