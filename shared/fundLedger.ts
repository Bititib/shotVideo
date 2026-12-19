export const FUND_KINDS: Record<string,string> = {opening:'启用时余额',initial:'账户初始余额',recharge:'充值',adjustment:'管理员调账',charge:'扣费 / 预扣',refund:'退款',credit:'其他增加',debit:'其他扣减',quota_mode:'额度模式变更',usage_opening:'启用时已用额度',usage_initial:'Token 初始已用额度',usage_increase:'其他已用额度增加',usage_decrease:'其他已用额度减少'};
export const FUND_ACCOUNTS: Record<string,string> = {user:'个人余额',org:'组织余额',token:'Token 剩余额度',token_usage:'Token 已用额度'};
export type FundTask = {id:number;model:string|null;status:string|null;userId:number|null;upstreamIds:string[]};
export type FundCallSource = 'api' | 'web' | 'admin' | 'system';
export type FundEntry = {id:number;account_type:string;account_id:number;account_name:string;user_id:number|null;user_name?:string|null;kind:string;delta:number|null;balance_before:number;balance_after:number;actor_id:number|null;actor_name:string|null;content_id:number|null;tasks?:FundTask[];operation:string|null;created_at:string;call_source?:FundCallSource};
export type FundLedgerResult = {items:FundEntry[];total:number;page:number;pageSize:number;startedAt:string|null;usageStartedAt?:string|null};

// Read-only projection, also used by the UI with older servers lacking call_source.
export function fundCallSource(entry: FundEntry, hasApiTask = false): FundCallSource {
  if (entry.actor_id != null || entry.operation?.startsWith('admin_')) return 'admin';
  if (['opening', 'initial', 'usage_opening', 'usage_initial', 'quota_mode'].includes(entry.kind)) return 'system';
  if (entry.kind === 'recharge' || entry.kind === 'adjustment') return 'admin';
  if (hasApiTask || entry.account_type === 'token' || entry.account_type === 'token_usage'
    || ['api_call', 'token_charge', 'token_refund'].includes(entry.operation || '')) return 'api';
  return 'web';
}
