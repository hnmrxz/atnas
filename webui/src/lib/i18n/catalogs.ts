/**
 * Translation catalogs for ATNAS — merged from per-domain fragments.
 *
 * Why fragments: page-level translation is parallel work, and a single shared
 * dictionary file would make every agent's edit conflict. Each fragment owns one
 * domain and carries BOTH locales, so an English key cannot be added without its
 * Chinese counterpart sitting right next to it.
 *
 * `merge()` throws on a duplicate key. That is deliberate: a silently shadowed
 * translation is a bug that no test would otherwise catch, and it can only happen
 * when two fragments disagree about ownership.
 */

import type { Catalog, Locale } from './catalogs/types';

import { en as enShell, zhCN as zhShell } from './catalogs/shell';
import { en as enStorage, zhCN as zhStorage } from './catalogs/storage';
import { en as enSharing, zhCN as zhSharing } from './catalogs/sharing';
import { en as enSystem, zhCN as zhSystem } from './catalogs/system';
import { en as enPages, zhCN as zhPages } from './catalogs/pages';
import { en as enValidation, zhCN as zhValidation } from './catalogs/validation';
import { en as enComponents, zhCN as zhComponents } from './catalogs/components';
import { en as enOnboarding, zhCN as zhOnboarding } from './catalogs/onboarding';
import { en as enErrors, zhCN as zhErrors } from './catalogs/errors';
import { en as enNetwork, zhCN as zhNetwork } from './catalogs/network';
import { en as enHardware, zhCN as zhHardware } from './catalogs/hardware';
import { en as enCompute, zhCN as zhCompute } from './catalogs/compute';
import { en as enPublic, zhCN as zhPublic } from './catalogs/public';
import { en as enDownloads, zhCN as zhDownloads } from './catalogs/downloads';
import { en as enSnapshots, zhCN as zhSnapshots } from './catalogs/snapshots';
import { en as enScheduler, zhCN as zhScheduler } from './catalogs/scheduler';
import { en as enWelcome, zhCN as zhWelcome } from './catalogs/welcome';
import { en as enStorageReport, zhCN as zhStorageReport } from './catalogs/storage-report';
import { en as enDirectory, zhCN as zhDirectory } from './catalogs/directory';
// Phone photo backup (foreground PWA). Its own fragment so the feature owns one
// file end to end, and so this work stream never edits a shared fragment.
import { en as enPhotoBackup, zhCN as zhPhotoBackup } from './catalogs/photo-backup';

function merge(name: string, parts: Catalog[]): Catalog {
	const out: Catalog = {};
	for (const part of parts) {
		for (const [key, value] of Object.entries(part)) {
			if (key in out) {
				throw new Error(`duplicate i18n key "${key}" (fragment: ${name})`);
			}
			out[key] = value;
		}
	}
	return out;
}

export const catalogs: Record<Locale, Catalog> = {
	en: merge('en', [enShell, enStorage, enSharing, enSystem, enPages, enValidation, enComponents, enOnboarding, enErrors, enNetwork, enHardware, enCompute, enPublic, enDownloads, enScheduler, enSnapshots, enWelcome, enStorageReport, enDirectory, enPhotoBackup]),
	'zh-CN': merge('zh-CN', [zhShell, zhStorage, zhSharing, zhSystem, zhPages, zhValidation, zhComponents, zhOnboarding, zhErrors, zhNetwork, zhHardware, zhCompute, zhPublic, zhDownloads, zhScheduler, zhSnapshots, zhWelcome, zhStorageReport, zhDirectory, zhPhotoBackup])
};

export type { Catalog, Locale };
