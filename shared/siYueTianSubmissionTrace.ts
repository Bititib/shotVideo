/** Only the admin content API exposes this projection. Never attach it to public content metadata. */
export interface SiYueTianSubmissionTrace {
  stage: 'local_block' | 'dispatch_started' | 'transport_error' | 'response_unreadable' | 'response_uncertain' | 'rejected' | 'task_received';
  at: string;
  endpoint?: string;
  elapsedMs?: number;
  bodySentMs?: number;
  httpStatus?: number;
  requestId?: string;
  code?: string;
  localReason?: 'route' | 'capacity' | 'batch_guard' | 'submission_guard' | 'preparation';
  replayCount?: number;
  lastReplayAt?: string;
}
