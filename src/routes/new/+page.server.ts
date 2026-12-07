import type { PageServerLoad } from './$types';
import { accountsFor, githubAccountsFor } from '#lib/server/owned.ts';
import { getSettings, listAwsProfiles, listProfiles } from '#lib/server/store.ts';

export const load: PageServerLoad = ({ locals }) => ({
	// The organization's and your own.
	accounts: accountsFor(locals.user),
	// The organization's profiles and your own rules (matched first).
	profiles: listProfiles().filter((p) => !p.ownerId || p.ownerId === locals.user?.id),
	githubAccounts: githubAccountsFor(locals.user),
	awsProfiles: listAwsProfiles(),
	settings: getSettings()
});
