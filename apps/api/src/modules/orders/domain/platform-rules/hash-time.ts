/**
 * B1-04zzzzt: platforms whose order reports come through several queries that may date one change
 * differently (taobao's two order scenes): the content hash ranks a report by its time.
 */
export function ranksReportsByTime(platform: string): boolean {
  return platform === 'taobao';
}
