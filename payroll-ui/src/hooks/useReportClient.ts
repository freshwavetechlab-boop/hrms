import { useSessionPreference } from './useRecruitmentPreferences'

export function useReportClient(userId: number | undefined, fallback = 0) {
  return useSessionPreference(`reports.client:${userId}`, fallback)
}
