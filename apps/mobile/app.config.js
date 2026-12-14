const fs = require('fs');
const path = require('path');

const baseAppJson = require('./app.json');

/**
 * Dynamic Expo config extending app.json:
 * - Attaches Firebase google-services.json when present locally or via EAS file secret
 * - Injects EAS projectId from EXPO_PUBLIC_EAS_PROJECT_ID when configured
 * - Ensures Android versionCode is set for release builds
 */
module.exports = ({ config }) => {
  const base = { ...baseAppJson.expo, ...config };
  const localGoogleServices = path.resolve(__dirname, 'google-services.json');
  const googleServicesFile =
    process.env.GOOGLE_SERVICES_JSON ||
    (fs.existsSync(localGoogleServices) ? './google-services.json' : undefined);

  const existingProjectId = base.extra && base.extra.eas && base.extra.eas.projectId;
  const projectId = existingProjectId || process.env.EXPO_PUBLIC_EAS_PROJECT_ID || undefined;

  return {
    ...base,
    android: {
      ...base.android,
      versionCode: (base.android && base.android.versionCode) || 1,
      ...(googleServicesFile ? { googleServicesFile } : {}),
    },
    extra: {
      ...base.extra,
      ...(projectId ? { eas: { projectId } } : {}),
    },
  };
};
