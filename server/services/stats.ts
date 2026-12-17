// Project completion statistics. Uses the same shared validation engine as the
// browser, so the dashboard numbers always match what users see in the grid.

import { db, type Q } from '../db';
import { registerJob } from '../lib/queue';
import { computeCompletion, resolveCompletionConfig, validateCatalog, type CatalogForValidation } from '../../shared/validation';
import type { ProjectSettings } from '../../shared/types';
import { loadCatalog, type FullCatalog } from './catalog';

export function validationInputs(catalog: FullCatalog, settings: ProjectSettings) {
  const data: CatalogForValidation = {
    products: catalog.products,
    variations: catalog.variations,
    categories: catalog.categories,
    attributes: catalog.attributes,
    customFields: catalog.customFields,
    mediaIds: new Set(catalog.media.filter((m) => m.status !== 'failed').map((m) => m.id)),
  };
  const completion = resolveCompletionConfig(settings.completion);
  return { data, opts: { completion, rules: settings.rules ?? [] } };
}

export function evaluateCatalog(catalog: FullCatalog, settings: ProjectSettings) {
  const { data, opts } = validationInputs(catalog, settings);
  const validation = validateCatalog(data, opts);
  const completion = computeCompletion(data, opts.completion, validation);
  return { validation, completion };
}

export async function refreshProjectStats(projectId: string, q: Q = db()) {
  const p = (await q.query(`SELECT id, status, settings FROM projects WHERE id = $1`, [projectId])).rows[0];
  if (!p) return null;
  const catalog = await loadCatalog(q, projectId);
  const { completion } = evaluateCatalog(catalog, p.settings ?? {});
  const s = completion.summary;
  let status = p.status;
  if (['draft', 'in_progress', 'ready_for_review'].includes(status)) {
    if (s.totalProducts === 0) status = status === 'ready_for_review' ? 'in_progress' : status;
    else if (s.score >= 100 && s.errorCount === 0) status = 'ready_for_review';
    else status = 'in_progress';
  }
  await q.query(
    `UPDATE projects SET completion = $2::jsonb, completion_score = $3, product_count = $4, variation_count = $5, image_count = $6, status = $7 WHERE id = $1`,
    [projectId, s, s.score, s.totalProducts, s.totalVariations, catalog.media.length, status],
  );
  return s;
}

registerJob('project.stats', async ({ projectId }) => {
  const s = await refreshProjectStats(projectId);
  return s ? { score: s.score, products: s.totalProducts } : null;
});
