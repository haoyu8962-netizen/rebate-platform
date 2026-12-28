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
export { createCampaignCollector } from './collect.ts';
export type { CampaignCollector, CampaignCollectorOptions } from './collect.ts';
export {
  createCampaignReminders,
  createCampaignReminderScan,
  deleteCampaignRemindersForUser,
} from './reminders.ts';
export type {
  CampaignReminders,
  CampaignReminderScan,
  CampaignReminderScanOptions,
  CampaignRemindersOptions,
} from './reminders.ts';
export type {
  CampaignForOpen,
  CampaignOf,
  CampaignStarting,
  RecordCampaignStarting,
} from './types.ts';
