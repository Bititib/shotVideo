export interface ChatModel {
  id: string;
  name: string;
  imageInput?: boolean;
  reasoningEfforts?: string[];
  defaultReasoningEffort?: string;
}

export const chatAttachmentLimit = 50;
export const chatAttachmentMaxBytes = 200 * 1024 * 1024;
export const chatVideoMaxBytes = 500 * 1024 * 1024;
export const chatAttachmentAccept = '.png,.jpg,.jpeg,.webp,.mp4,.webm,.mov,.pdf,.docx,.txt,.md,.csv,.json';
export const chatImageExtension = /\.(png|jpe?g|webp)$/i;
export const chatVideoExtension = /\.(mp4|webm|mov)$/i;

export interface ChatAttachment {
  name: string;
  kind: 'image' | 'video' | 'document';
}

export interface ChatConversation {
  id: string;
  title: string;
  updatedAt: number;
}

export interface ChatTurn {
  id: string;
  model: string;
  question: string;
  answer: string;
  status: 'running' | 'complete' | 'failed' | 'review';
  error: string | null;
  attachments?: ChatAttachment[];
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  cost?: number;
}

export type ChatEvent = { delta: string } | { turn: ChatTurn };
