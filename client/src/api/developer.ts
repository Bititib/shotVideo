import { api } from './client';
import type { DeveloperModelCatalog } from '../../../shared/developerModels';
import type { ModelSuccessRateResponse, SuccessRateWindow } from '../../../shared/modelSuccessRate';

export const developerApi = {
  getPublicModels(signal?: AbortSignal) {
    return api.get<DeveloperModelCatalog>('/developer/models/public', { signal, skipAuth: true });
  },
  getModelSuccessRates(window: SuccessRateWindow = '24h', signal?: AbortSignal) {
    return api.get<ModelSuccessRateResponse>(`/developer/models/success-rates?window=${encodeURIComponent(window)}`, {
      signal,
      skipAuth: true,
    });
  },
  getStandardModels(signal?: AbortSignal) {
    return api.get<DeveloperModelCatalog>('/developer/models/standard', { signal });
  },
  getModels(tokenId: number, signal?: AbortSignal) {
    return api.get<DeveloperModelCatalog>(`/developer/models?tokenId=${tokenId}`, { signal });
  },
};
