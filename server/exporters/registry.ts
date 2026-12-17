// Exporter registry. New CMS adapters are added by implementing `Exporter`
// in a new module and registering it here — nothing else needs to change.

import type { Exporter } from './types';
import { shopifyExporter } from './shopify';
import { wooExporter } from './woocommerce';
import { magentoExporter } from './magento';
import { bigcommerceExporter } from './bigcommerce';
import { genericCsvExporter, jsonExporter, xlsxExporter } from './generic';

const exporters = new Map<string, Exporter>();

export function registerExporter(e: Exporter) {
  exporters.set(e.id, e);
}

[shopifyExporter, wooExporter, magentoExporter, bigcommerceExporter, genericCsvExporter, xlsxExporter, jsonExporter].forEach(registerExporter);

export function getExporter(id: string): Exporter | undefined {
  return exporters.get(id);
}

export function listExporters(): Exporter[] {
  return [...exporters.values()];
}
