// Expo config plugin: adds Google Play In-App Updates (IMMEDIATE mode) to Android.
// Because /android is gitignored and generated during `expo prebuild` / EAS Build,
// this keeps the native dependency and MainActivity lifecycle hooks reproducible.

const { withAppBuildGradle, withMainActivity } = require('expo/config-plugins');

const PLAY_UPDATE_DEPS = [
  '    implementation("com.google.android.play:app-update:2.1.0")',
  '    implementation("com.google.android.play:app-update-ktx:2.1.0")',
].join('\n');

const PLAY_UPDATE_IMPORTS = [
  'import android.app.Activity',
  'import androidx.activity.result.ActivityResultLauncher',
  'import androidx.activity.result.IntentSenderRequest',
  'import androidx.activity.result.contract.ActivityResultContracts',
  'import com.google.android.play.core.appupdate.AppUpdateInfo',
  'import com.google.android.play.core.appupdate.AppUpdateManager',
  'import com.google.android.play.core.appupdate.AppUpdateManagerFactory',
  'import com.google.android.play.core.appupdate.AppUpdateOptions',
  'import com.google.android.play.core.install.model.AppUpdateType',
  'import com.google.android.play.core.install.model.UpdateAvailability',
].join('\n');

const PLAY_UPDATE_FIELDS = `  private var appUpdateManager: AppUpdateManager? = null
  private var updateFlowInProgress = false
  private val updateResultLauncher: ActivityResultLauncher<IntentSenderRequest> =
      registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { result ->
        updateFlowInProgress = false
        if (result.resultCode == Activity.RESULT_CANCELED) {
          finish()
        }
      }`;

const PLAY_UPDATE_ON_CREATE = `    appUpdateManager = AppUpdateManagerFactory.create(this)
    checkForImmediateUpdate(onlyInProgress = false)`;

const PLAY_UPDATE_METHODS = `
  override fun onResume() {
    super.onResume()
    checkForImmediateUpdate(onlyInProgress = true)
  }

  private fun checkForImmediateUpdate(onlyInProgress: Boolean) {
    val manager = appUpdateManager ?: return
    manager.appUpdateInfo.addOnSuccessListener { info ->
      val availability = info.updateAvailability()
      val shouldStart =
          if (onlyInProgress) {
            availability == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS
          } else {
            (availability == UpdateAvailability.UPDATE_AVAILABLE ||
                availability == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS) &&
                info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE)
          }
      if (shouldStart) {
        startImmediateUpdate(manager, info)
      }
    }
  }

  private fun startImmediateUpdate(manager: AppUpdateManager, info: AppUpdateInfo) {
    if (updateFlowInProgress || isFinishing || isDestroyed) return
    updateFlowInProgress = true
    try {
      val options = AppUpdateOptions.newBuilder(AppUpdateType.IMMEDIATE).build()
      val started = manager.startUpdateFlowForResult(info, updateResultLauncher, options)
      if (!started) {
        updateFlowInProgress = false
      }
    } catch (_: Exception) {
      updateFlowInProgress = false
    }
  }`;

function withPlayUpdateGradle(config) {
  return withAppBuildGradle(config, (cfg) => {
    const contents = cfg.modResults.contents;
    if (contents.includes('com.google.android.play:app-update')) return cfg;
    const anchor = 'implementation("com.facebook.react:react-android")';
    if (!contents.includes(anchor)) {
      throw new Error('withPlayInAppUpdate: could not find react-android dependency in app/build.gradle');
    }
    cfg.modResults.contents = contents.replace(anchor, `${anchor}\n\n${PLAY_UPDATE_DEPS}`);
    return cfg;
  });
}

function withPlayUpdateMainActivity(config) {
  return withMainActivity(config, (cfg) => {
    if (cfg.modResults.language !== 'kt') {
      throw new Error(`withPlayInAppUpdate: expected Kotlin MainActivity, got ${cfg.modResults.language}`);
    }
    let src = cfg.modResults.contents;
    if (src.includes('AppUpdateManagerFactory')) return cfg;

    const importAnchor = 'import android.os.Bundle';
    if (!src.includes(importAnchor)) {
      throw new Error('withPlayInAppUpdate: could not find android.os.Bundle import in MainActivity.kt');
    }
    src = src.replace(importAnchor, `${importAnchor}\n${PLAY_UPDATE_IMPORTS}`);

    const classAnchor = 'class MainActivity : ReactActivity() {';
    if (!src.includes(classAnchor)) {
      throw new Error('withPlayInAppUpdate: could not find MainActivity class declaration');
    }
    src = src.replace(classAnchor, `${classAnchor}\n${PLAY_UPDATE_FIELDS}\n`);

    const onCreateMatch = src.match(/super\.onCreate\([^)]*\)/);
    if (!onCreateMatch) {
      throw new Error('withPlayInAppUpdate: could not find super.onCreate(...) in MainActivity.kt');
    }
    src = src.replace(onCreateMatch[0], `${onCreateMatch[0]}\n${PLAY_UPDATE_ON_CREATE}`);

    const endAnchor = /\n\}\s*$/;
    if (!endAnchor.test(src)) {
      throw new Error('withPlayInAppUpdate: could not find closing brace of MainActivity.kt');
    }
    src = src.replace(endAnchor, `\n${PLAY_UPDATE_METHODS}\n}\n`);

    cfg.modResults.contents = src;
    return cfg;
  });
}

module.exports = function withPlayInAppUpdate(config) {
  return withPlayUpdateMainActivity(withPlayUpdateGradle(config));
};
