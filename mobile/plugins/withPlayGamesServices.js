// Expo config plugin: adds Google Play Games Services v2 SDK and the React Native
// native bridge (PlayGamesModule.kt + PlayGamesPackage.kt) to Android.
//
// Set PLAY_GAMES_APP_ID in .env (or EAS environment variables for cloud builds)
// to your numeric Project ID from Google Play Console -> Play Games Services ->
// Setup and management -> Configuration.

const fs = require('fs');
const path = require('path');
const {
  AndroidConfig,
  withAndroidManifest,
  withAppBuildGradle,
  withDangerousMod,
  withMainApplication,
  withStringsXml,
} = require('expo/config-plugins');

const PLAY_GAMES_DEP = '    implementation("com.google.android.gms:play-services-games-v2:20.1.2")';
const PLAY_GAMES_META = 'com.google.android.gms.games.APP_ID';
const PLAY_GAMES_STRING = 'game_services_project_id';
const PLAY_GAMES_PROVIDER = 'com.google.android.gms.games.provider.PlayGamesInitProvider';
const BRIDGE_PKG_SUBDIR = ['app', 'src', 'main', 'java', 'com', 'offroadracing4x4', 'app', 'playgames'];

const PLAY_GAMES_PACKAGE_KT = `package com.offroadracing4x4.app.playgames

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class PlayGamesPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(PlayGamesModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
`;

const PLAY_GAMES_MODULE_KT = `package com.offroadracing4x4.app.playgames

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.games.PlayGames
import com.google.android.gms.games.PlayGamesSdk
import com.google.android.gms.games.Player
import com.google.android.gms.games.achievement.Achievement

class PlayGamesModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  private var pendingUiPromise: Promise? = null

  private val activityListener = object : BaseActivityEventListener() {
    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
      if (requestCode != RC_GAMES_UI) return
      val p = pendingUiPromise ?: return
      pendingUiPromise = null
      p.resolve(true)
    }
  }

  init {
    reactContext.addActivityEventListener(activityListener)
  }

  override fun getName(): String = "PlayGamesModule"

  @Suppress("DEPRECATION")
  private fun hasConfiguredAppId(): Boolean {
    return try {
      val info = reactContext.packageManager.getApplicationInfo(
        reactContext.packageName,
        PackageManager.GET_META_DATA,
      )
      val value = info.metaData?.get("${PLAY_GAMES_META}")
      value != null && value.toString().isNotBlank()
    } catch (_: Exception) {
      false
    }
  }

  private fun mapPlayer(player: Player): WritableMap {
    val out = Arguments.createMap()
    out.putString("playerId", player.playerId)
    out.putString("displayName", player.displayName)
    out.putString("title", player.title ?: "")
    out.putString("iconImageUri", player.iconImageUri?.toString())
    out.putString("hiResImageUri", player.hiResImageUri?.toString())
    return out
  }

  private fun rejectApiError(promise: Promise, defaultCode: String, err: Exception?) {
    val api = err as? ApiException
    val code = when (api?.statusCode) {
      CommonStatusCodes.SIGN_IN_REQUIRED -> "NOT_AUTHENTICATED"
      CommonStatusCodes.NETWORK_ERROR -> "NETWORK_ERROR"
      CommonStatusCodes.TIMEOUT -> "NETWORK_ERROR"
      CommonStatusCodes.DEVELOPER_ERROR -> "DEVELOPER_ERROR"
      else -> defaultCode
    }
    val msg = if (api != null) "\${err?.message ?: "Google Play Games error"} (status \${api.statusCode})" else (err?.message ?: "Google Play Games error")
    promise.reject(code, msg, err)
  }

  private fun requireReadyActivity(promise: Promise): Activity? {
    if (!hasConfiguredAppId()) {
      promise.reject("NOT_CONFIGURED", "PLAY_GAMES_APP_ID is not configured in AndroidManifest.xml")
      return null
    }
    val activity = reactContext.currentActivity
    if (activity == null) {
      promise.reject("NO_ACTIVITY", "Current Android activity is not available")
      return null
    }
    return activity
  }

  private fun resolvePlayerInto(activity: Activity, out: WritableMap, promise: Promise) {
    PlayGames.getPlayersClient(activity).currentPlayer
      .addOnSuccessListener { player ->
        if (player != null) {
          out.putMap("player", mapPlayer(player))
        } else {
          out.putNull("player")
        }
        promise.resolve(out)
      }
      .addOnFailureListener {
        out.putNull("player")
        promise.resolve(out)
      }
  }

  private fun resolveAuthAndPlayer(activity: Activity, promise: Promise) {
    PlayGames.getGamesSignInClient(activity).isAuthenticated
      .addOnSuccessListener { auth ->
        val out = Arguments.createMap()
        out.putBoolean("available", true)
        out.putBoolean("isAuthenticated", auth.isAuthenticated)
        if (!auth.isAuthenticated) {
          out.putNull("player")
          promise.resolve(out)
          return@addOnSuccessListener
        }
        resolvePlayerInto(activity, out, promise)
      }
      .addOnFailureListener { e ->
        rejectApiError(promise, "AUTH_CHECK_FAILED", e)
      }
  }

  @ReactMethod
  fun isAvailable(promise: Promise) {
    promise.resolve(hasConfiguredAppId())
  }

  @ReactMethod
  fun initialize(promise: Promise) {
    val activity = requireReadyActivity(promise) ?: return
    try {
      PlayGamesSdk.initialize(reactContext)
    } catch (e: Exception) {
      rejectApiError(promise, "INIT_FAILED", e)
      return
    }
    resolveAuthAndPlayer(activity, promise)
  }

  @ReactMethod
  fun getAuthStatus(promise: Promise) {
    val activity = requireReadyActivity(promise) ?: return
    resolveAuthAndPlayer(activity, promise)
  }

  @ReactMethod
  fun signIn(promise: Promise) {
    val activity = requireReadyActivity(promise) ?: return
    PlayGames.getGamesSignInClient(activity).signIn()
      .addOnSuccessListener { auth ->
        val out = Arguments.createMap()
        out.putBoolean("available", true)
        out.putBoolean("isAuthenticated", auth.isAuthenticated)
        if (!auth.isAuthenticated) {
          out.putNull("player")
          promise.resolve(out)
          return@addOnSuccessListener
        }
        resolvePlayerInto(activity, out, promise)
      }
      .addOnFailureListener { e ->
        rejectApiError(promise, "SIGN_IN_FAILED", e)
      }
  }

  @ReactMethod
  fun getPlayerInfo(promise: Promise) {
    val activity = requireReadyActivity(promise) ?: return
    PlayGames.getPlayersClient(activity).currentPlayer
      .addOnSuccessListener { player ->
        if (player == null) {
          promise.resolve(null)
        } else {
          promise.resolve(mapPlayer(player))
        }
      }
      .addOnFailureListener { e ->
        rejectApiError(promise, "PLAYER_INFO_FAILED", e)
      }
  }

  @ReactMethod
  fun signOut(promise: Promise) {
    val out = Arguments.createMap()
    out.putBoolean("supported", false)
    out.putString("reason", "Google Play Games Services v2 does not support in-app sign-out. Manage accounts in the Play Games app.")
    promise.resolve(out)
  }

  @ReactMethod
  fun submitLeaderboardScore(leaderboardId: String, score: Double, promise: Promise) {
    val activity = requireReadyActivity(promise) ?: return
    if (leaderboardId.isBlank()) {
      promise.reject("INVALID_ID", "Leaderboard ID is empty")
      return
    }
    val value = score.toLong().coerceAtLeast(0L)
    PlayGames.getLeaderboardsClient(activity)
      .submitScoreImmediate(leaderboardId, value)
      .addOnSuccessListener { data ->
        val out = Arguments.createMap()
        out.putBoolean("submitted", true)
        out.putString("leaderboardId", data?.leaderboardId ?: leaderboardId)
        out.putDouble("score", value.toDouble())
        promise.resolve(out)
      }
      .addOnFailureListener { e ->
        rejectApiError(promise, "LEADERBOARD_SUBMIT_FAILED", e)
      }
  }

  @ReactMethod
  fun showLeaderboard(leaderboardId: String, promise: Promise) {
    val activity = requireReadyActivity(promise) ?: return
    if (leaderboardId.isBlank()) {
      promise.reject("INVALID_ID", "Leaderboard ID is empty")
      return
    }
    if (pendingUiPromise != null) {
      promise.reject("UI_BUSY", "Another Play Games screen is already open")
      return
    }
    PlayGames.getLeaderboardsClient(activity)
      .getLeaderboardIntent(leaderboardId)
      .addOnSuccessListener { intent ->
        try {
          pendingUiPromise = promise
          activity.startActivityForResult(intent, RC_GAMES_UI)
        } catch (e: Exception) {
          pendingUiPromise = null
          rejectApiError(promise, "LEADERBOARD_UI_FAILED", e)
        }
      }
      .addOnFailureListener { e ->
        rejectApiError(promise, "LEADERBOARD_UI_FAILED", e)
      }
  }

  @ReactMethod
  fun loadAchievements(forceReload: Boolean, promise: Promise) {
    val activity = requireReadyActivity(promise) ?: return
    PlayGames.getAchievementsClient(activity)
      .load(forceReload)
      .addOnSuccessListener { annotated ->
        val buffer = annotated.get()
        if (buffer == null) {
          promise.resolve(Arguments.createArray())
          return@addOnSuccessListener
        }
        val list = Arguments.createArray()
        try {
          for (item in buffer) {
            val row = Arguments.createMap()
            row.putString("id", item.achievementId)
            row.putString("name", item.name)
            row.putString("description", item.description)
            val isInc = item.type == Achievement.TYPE_INCREMENTAL
            row.putString("type", if (isInc) "incremental" else "standard")
            row.putString(
              "state",
              when (item.state) {
                Achievement.STATE_UNLOCKED -> "unlocked"
                Achievement.STATE_REVEALED -> "revealed"
                else -> "hidden"
              },
            )
            if (isInc) {
              row.putInt("currentSteps", item.currentSteps)
              row.putInt("totalSteps", item.totalSteps)
            } else {
              row.putInt("currentSteps", if (item.state == Achievement.STATE_UNLOCKED) 1 else 0)
              row.putInt("totalSteps", 1)
            }
            row.putDouble("lastUpdatedTimestamp", item.lastUpdatedTimestamp.toDouble())
            list.pushMap(row)
          }
          promise.resolve(list)
        } finally {
          buffer.close()
        }
      }
      .addOnFailureListener { e ->
        rejectApiError(promise, "ACHIEVEMENTS_LOAD_FAILED", e)
      }
  }

  @ReactMethod
  fun unlockAchievement(achievementId: String, promise: Promise) {
    val activity = requireReadyActivity(promise) ?: return
    if (achievementId.isBlank()) {
      promise.reject("INVALID_ID", "Achievement ID is empty")
      return
    }
    PlayGames.getAchievementsClient(activity)
      .unlockImmediate(achievementId)
      .addOnSuccessListener {
        val out = Arguments.createMap()
        out.putBoolean("unlocked", true)
        out.putString("achievementId", achievementId)
        promise.resolve(out)
      }
      .addOnFailureListener { e ->
        rejectApiError(promise, "ACHIEVEMENT_UNLOCK_FAILED", e)
      }
  }

  @ReactMethod
  fun incrementAchievement(achievementId: String, steps: Int, promise: Promise) {
    val activity = requireReadyActivity(promise) ?: return
    if (achievementId.isBlank()) {
      promise.reject("INVALID_ID", "Achievement ID is empty")
      return
    }
    if (steps <= 0) {
      promise.reject("INVALID_STEPS", "Increment steps must be greater than 0")
      return
    }
    PlayGames.getAchievementsClient(activity)
      .incrementImmediate(achievementId, steps)
      .addOnSuccessListener { unlocked ->
        val out = Arguments.createMap()
        out.putString("achievementId", achievementId)
        out.putInt("steps", steps)
        out.putBoolean("unlocked", unlocked == true)
        promise.resolve(out)
      }
      .addOnFailureListener { e ->
        rejectApiError(promise, "ACHIEVEMENT_INCREMENT_FAILED", e)
      }
  }

  @ReactMethod
  fun showAchievements(promise: Promise) {
    val activity = requireReadyActivity(promise) ?: return
    if (pendingUiPromise != null) {
      promise.reject("UI_BUSY", "Another Play Games screen is already open")
      return
    }
    PlayGames.getAchievementsClient(activity)
      .getAchievementsIntent()
      .addOnSuccessListener { intent ->
        try {
          pendingUiPromise = promise
          activity.startActivityForResult(intent, RC_GAMES_UI)
        } catch (e: Exception) {
          pendingUiPromise = null
          rejectApiError(promise, "ACHIEVEMENTS_UI_FAILED", e)
        }
      }
      .addOnFailureListener { e ->
        rejectApiError(promise, "ACHIEVEMENTS_UI_FAILED", e)
      }
  }

  companion object {
    private const val RC_GAMES_UI = 9001
  }
}
`;

function readProjectId() {
  const value = (process.env.PLAY_GAMES_APP_ID || '').trim();
  if (value && !/^\d{6,}$/.test(value)) {
    throw new Error('PLAY_GAMES_APP_ID must be the numeric Google Play Games Services Project ID (at least 6 digits)');
  }
  return value;
}

function withPlayGamesGradle(config) {
  return withAppBuildGradle(config, (cfg) => {
    const contents = cfg.modResults.contents;
    if (contents.includes('com.google.android.gms:play-services-games-v2')) return cfg;
    const anchor = 'implementation("com.facebook.react:react-android")';
    if (!contents.includes(anchor)) {
      throw new Error('withPlayGamesServices: could not find react-android dependency in app/build.gradle');
    }
    cfg.modResults.contents = contents.replace(anchor, `${anchor}\n\n${PLAY_GAMES_DEP}`);
    return cfg;
  });
}

function withPlayGamesStrings(config, projectId) {
  return withStringsXml(config, (cfg) => {
    if (projectId) {
      cfg.modResults = AndroidConfig.Strings.setStringItem(
        [{ $: { name: PLAY_GAMES_STRING, translatable: 'false' }, _: projectId }],
        cfg.modResults,
      );
    } else {
      cfg.modResults = AndroidConfig.Strings.removeStringItem(PLAY_GAMES_STRING, cfg.modResults);
    }
    return cfg;
  });
}

function withPlayGamesManifest(config, projectId) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults;
    const mainApp = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);

    mainApp.provider = (mainApp.provider || []).filter(
      (p) => p.$?.['android:name'] !== PLAY_GAMES_PROVIDER,
    );

    if (projectId) {
      AndroidConfig.Manifest.addMetaDataItemToMainApplication(
        mainApp,
        PLAY_GAMES_META,
        `@string/${PLAY_GAMES_STRING}`,
      );
    } else {
      AndroidConfig.Manifest.ensureToolsAvailable(manifest);
      AndroidConfig.Manifest.removeMetaDataItemFromMainApplication(mainApp, PLAY_GAMES_META);
      mainApp.provider.push({
        $: {
          'android:name': PLAY_GAMES_PROVIDER,
          'android:authorities': '${applicationId}.playgamesinitprovider',
          'tools:node': 'remove',
        },
      });
    }

    return cfg;
  });
}

function withPlayGamesBridgeFiles(config) {
  return withDangerousMod(config, [
    'android',
    async (cfg) => {
      const dir = path.join(cfg.modRequest.platformProjectRoot, ...BRIDGE_PKG_SUBDIR);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'PlayGamesPackage.kt'), PLAY_GAMES_PACKAGE_KT, 'utf8');
      fs.writeFileSync(path.join(dir, 'PlayGamesModule.kt'), PLAY_GAMES_MODULE_KT, 'utf8');
      return cfg;
    },
  ]);
}

function withPlayGamesMainApplication(config, projectId) {
  return withMainApplication(config, (cfg) => {
    if (cfg.modResults.language !== 'kt') {
      throw new Error(`withPlayGamesServices: expected Kotlin MainApplication, got ${cfg.modResults.language}`);
    }
    let src = cfg.modResults.contents;

    const appImportAnchor = 'import android.app.Application';
    if (!src.includes(appImportAnchor)) {
      throw new Error('withPlayGamesServices: could not find android.app.Application import in MainApplication.kt');
    }
    if (!src.includes('import com.offroadracing4x4.app.playgames.PlayGamesPackage')) {
      src = src.replace(
        appImportAnchor,
        `${appImportAnchor}\nimport com.offroadracing4x4.app.playgames.PlayGamesPackage`,
      );
    }

    if (!src.includes('add(PlayGamesPackage())')) {
      const pkgAnchor = 'PackageList(this).packages.apply {';
      if (!src.includes(pkgAnchor)) {
        throw new Error('withPlayGamesServices: could not find PackageList(this).packages.apply in MainApplication.kt');
      }
      src = src.replace(pkgAnchor, `${pkgAnchor}\n          add(PlayGamesPackage())`);
    }

    if (projectId && !src.includes('PlayGamesSdk')) {
      src = src.replace(appImportAnchor, `${appImportAnchor}\nimport com.google.android.gms.games.PlayGamesSdk`);
      const onCreateAnchor = 'super.onCreate()';
      if (!src.includes(onCreateAnchor)) {
        throw new Error('withPlayGamesServices: could not find super.onCreate() in MainApplication.kt');
      }
      src = src.replace(onCreateAnchor, `${onCreateAnchor}\n    PlayGamesSdk.initialize(this)`);
    }

    cfg.modResults.contents = src;
    return cfg;
  });
}

module.exports = function withPlayGamesServices(config) {
  const projectId = readProjectId();
  return withPlayGamesMainApplication(
    withPlayGamesBridgeFiles(
      withPlayGamesManifest(
        withPlayGamesStrings(withPlayGamesGradle(config), projectId),
        projectId,
      ),
    ),
    projectId,
  );
};
