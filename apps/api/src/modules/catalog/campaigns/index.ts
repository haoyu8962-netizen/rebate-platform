// B1-38: public surface of the marketing campaigns; re-exported by catalog/index.ts.
export { createCampaignAdmin } from './admin.ts';
export type {
  CampaignAdmin,
  CampaignAdminActor,
  CampaignAdminOptions,
  CampaignAdminQuery,
} from './admin.ts';
export { createCampaignOf, createCampaignReads } from './calendar.ts';
export type { CampaignListQuery, CampaignReads, CampaignReadsOptions } from './calendar.ts';
export { CampaignWorkerModule } from './campaign-worker.module.ts';
export type { CampaignWorkerOptions } from './campaign-worker.module.ts';
export { COLLECT_INTERVAL_MS, COLLECT_LEASE_MS, createCampaignCollector } from './collect.ts';
export type { CampaignCollector, CampaignCollectorOptions } from './collect.ts';
export { CampaignError } from './errors.ts';
export type { CampaignErrorData } from './errors.ts';
export {
  createCampaignReminders,
  createCampaignReminderScan,
  deleteCampaignRemindersForUser,
  MAX_CAMPAIGN_REMINDERS,
} from './reminders.ts';
export type {
  CampaignReminders,
  CampaignReminderScan,
  CampaignReminderScanOptions,
  CampaignRemindersOptions,
} from './reminders.ts';
export { createCampaignVenues } from './venues.ts';
export type { CampaignVenue, CampaignVenues } from './venues.ts';
export { collectSwitch, openSwitch, REMIND_LEAD_MS, REMIND_SWITCH } from './types.ts';
export type {
  CampaignForOpen,
  CampaignOf,
  CampaignStarting,
  RecordCampaignStarting,
} from './types.ts';
