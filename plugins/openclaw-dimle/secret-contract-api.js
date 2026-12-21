import { createSimpleChannelSecretContract } from 'openclaw/plugin-sdk/channel-secret-basic-runtime';
export const { secretTargetRegistryEntries, collectRuntimeConfigAssignments } = createSimpleChannelSecretContract({
  channelKey: 'dimle', label: 'Dimle', accountFields: ['apiKey'], channelFields: ['apiKey'], mode: 'channel-only',
});
