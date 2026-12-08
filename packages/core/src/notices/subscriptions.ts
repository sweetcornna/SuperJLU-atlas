import type { Subscription } from '../api.ts';

export function subscriptionKey(rule: Omit<Subscription, 'id' | 'createdAt'>): string {
  return JSON.stringify([[...rule.keywords ?? [rule.keyword]].sort(), [...rule.depts ?? []].sort(),
    rule.sources === 'all' ? 'all' : [...rule.sources].sort(), rule.channel]);
}
