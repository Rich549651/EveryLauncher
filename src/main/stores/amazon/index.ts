import type { StoreAdapter } from '../adapter';
import { createManagedStore, type ManagedOptions } from '../managed';

export const createAmazonStore = (options: Pick<ManagedOptions, 'client' | 'proton' | 'cacheFile' | 'partialsFile' | 'login'>): StoreAdapter =>
  createManagedStore({ id: 'amazon', name: 'Amazon Games', short: 'Amazon', ...options });
