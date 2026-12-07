import { createContext, useContext } from 'react'

export type RewardKind = 'submission' | 'approval' | 'checkIn' | 'checkOut'
export type AwardPeopleHubXp = (kind: RewardKind, source?: HTMLElement | null) => void

export const peopleHubRewards: Record<RewardKind, number> = { submission: 15, approval: 10, checkIn: 50, checkOut: 20 }
export const PeopleHubRewardAction = createContext<AwardPeopleHubXp>(() => undefined)
export const PeopleHubXp = createContext(0)

export function usePeopleHubRewards() {
  return useContext(PeopleHubRewardAction)
}

export function usePeopleHubXp() {
  return useContext(PeopleHubXp)
}
