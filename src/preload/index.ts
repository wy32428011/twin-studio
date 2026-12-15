import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../shared/channels';
import type { TwinBridge } from '../shared/bridge';

// 每个方法均绑定固定通道，不暴露 ipcRenderer 或事件对象。
const bridge: TwinBridge = {
  app: {
    getPreferences: () => ipcRenderer.invoke(IPC.preferencesGet),
    setPreferences: (preferences) => ipcRenderer.invoke(IPC.preferencesSet, preferences),
    minimize: () => ipcRenderer.invoke(IPC.windowMinimize),
    toggleMaximize: () => ipcRenderer.invoke(IPC.windowToggleMaximize),
    requestClose: () => ipcRenderer.invoke(IPC.windowRequestClose),
    confirmClose: () => ipcRenderer.invoke(IPC.windowConfirmClose),
    setDirty: (dirty) => ipcRenderer.invoke(IPC.windowSetDirty, dirty),
    setDashboardDirty: (dirty) => ipcRenderer.invoke(IPC.appSetDashboardDirty, dirty),
    setActiveScene: (projectId, sceneId) => ipcRenderer.invoke(IPC.windowSetActiveScene, projectId, sceneId),
    onCloseRequested: (callback) => {
      if (typeof callback !== 'function') throw new TypeError('回调必须是函数');
      const listener = () => callback();
      ipcRenderer.on(IPC.windowCloseRequested, listener);
      return () => ipcRenderer.removeListener(IPC.windowCloseRequested, listener);
    }
  },
  projects: {
    listRecent: () => ipcRenderer.invoke(IPC.projectsListRecent),
    create: (name) => ipcRenderer.invoke(IPC.projectsCreate, name),
    open: () => ipcRenderer.invoke(IPC.projectsOpen),
    openRecent: (projectId) => ipcRenderer.invoke(IPC.projectsOpenRecent, projectId),
    current: () => ipcRenderer.invoke(IPC.projectsCurrent),
    close: (projectId) => ipcRenderer.invoke(IPC.projectsClose, projectId),
    setDefaultScene: (projectId, sceneId, expectedRevision) => ipcRenderer.invoke(IPC.projectsSetDefaultScene, projectId, sceneId, expectedRevision),
    removeRecent: (projectId) => ipcRenderer.invoke(IPC.projectsRemoveRecent, projectId),
    onStateChanged: (callback) => {
      if (typeof callback !== 'function') throw new TypeError('回调必须是函数');
      const listener = (_event: Electron.IpcRendererEvent, value: Parameters<typeof callback>[0]) => callback(value);
      ipcRenderer.on(IPC.projectsStateChanged, listener);
      return () => ipcRenderer.removeListener(IPC.projectsStateChanged, listener);
    }
  },
  dashboards: {
    list: (projectId) => ipcRenderer.invoke(IPC.dashboardsList, projectId),
    load: (projectId, dashboardId) => ipcRenderer.invoke(IPC.dashboardsLoad, projectId, dashboardId),
    create: (projectId, name) => ipcRenderer.invoke(IPC.dashboardsCreate, projectId, name),
    save: (projectId, document, expectedRevision) => ipcRenderer.invoke(IPC.dashboardsSave, projectId, document, expectedRevision)
  },
  scenes: {
    list: (projectId) => ipcRenderer.invoke(IPC.scenesList, projectId),
    create: (projectId, name, setAsDefault) => ipcRenderer.invoke(IPC.scenesCreate, projectId, name, setAsDefault),
    load: (projectId, sceneId) => ipcRenderer.invoke(IPC.scenesLoad, projectId, sceneId),
    estimateLoad: (projectId, scene, assets) => ipcRenderer.invoke(IPC.scenesEstimateLoad, projectId, scene, assets),
    save: (projectId, document, expectedRevision) => ipcRenderer.invoke(IPC.scenesSave, projectId, document, expectedRevision),
    saveAs: (projectId, document, name) => ipcRenderer.invoke(IPC.scenesSaveAs, projectId, document, name),
    backupDraft: (projectId, document, assets) => ipcRenderer.invoke(IPC.scenesBackupDraft, projectId, document, assets),
    restoreDraft: (projectId) => ipcRenderer.invoke(IPC.scenesRestoreDraft, projectId),
    rename: (projectId, sceneId, name, expectedRevision) => ipcRenderer.invoke(IPC.scenesRename, projectId, sceneId, name, expectedRevision),
    duplicate: (projectId, sceneId, name, setAsDefault) => ipcRenderer.invoke(IPC.scenesDuplicate, projectId, sceneId, name, setAsDefault),
    remove: (projectId, sceneId, expectedRevision) => ipcRenderer.invoke(IPC.scenesRemove, projectId, sceneId, expectedRevision),
    import: (projectId, name) => ipcRenderer.invoke(IPC.scenesImport, projectId, name),
    reorder: (projectId, sceneIds, expectedRevision) => ipcRenderer.invoke(IPC.scenesReorder, projectId, sceneIds, expectedRevision)
  },
  assets: {
    list: (projectId) => ipcRenderer.invoke(IPC.assetsList, projectId),
    import: (projectId, kind, options) => options === undefined
      ? ipcRenderer.invoke(IPC.assetsImport, projectId, kind)
      : ipcRenderer.invoke(IPC.assetsImport, projectId, kind, options),
    importBatch: (projectId, kind, options) => options === undefined
      ? ipcRenderer.invoke(IPC.assetsImportBatch, projectId, kind)
      : ipcRenderer.invoke(IPC.assetsImportBatch, projectId, kind, options),
    importBuiltin: (projectId, modelKey) => ipcRenderer.invoke(IPC.assetsImportBuiltin, projectId, modelKey),
    reimportModel: (projectId, assetId) => ipcRenderer.invoke(IPC.assetsReimportModel, projectId, assetId),
    inspect: (projectId, assetId) => ipcRenderer.invoke(IPC.assetsInspect, projectId, assetId),
    repairFile: (projectId, assetId, file) => ipcRenderer.invoke(IPC.assetsRepairFile, projectId, assetId, file),
    importCubemap: (projectId) => ipcRenderer.invoke(IPC.assetsImportCubemap, projectId),
    references: (projectId, assetId) => ipcRenderer.invoke(IPC.assetsReferences, projectId, assetId),
    remove: (projectId, assetId) => ipcRenderer.invoke(IPC.assetsRemove, projectId, assetId)
  },
  lighting: {
    getBlender: () => ipcRenderer.invoke(IPC.lightingGetBlender),
    chooseBlender: () => ipcRenderer.invoke(IPC.lightingChooseBlender),
    checkBlender: () => ipcRenderer.invoke(IPC.lightingCheckBlender),
    detectDevices: () => ipcRenderer.invoke(IPC.lightingDetectDevices),
    getBakeCapacity: (projectId) => ipcRenderer.invoke(IPC.lightingGetBakeCapacity, projectId),
    beginBake: (request) => ipcRenderer.invoke(IPC.lightingBeginBake, request),
    prepareBakeUpload: (projectId, jobId, upload) => ipcRenderer.invoke(IPC.lightingPrepareBakeUpload, projectId, jobId, upload),
    appendBakeChunk: (projectId, jobId, offset, bytes) => ipcRenderer.invoke(IPC.lightingAppendBakeChunk, projectId, jobId, offset, bytes),
    finishBake: (projectId, jobId) => ipcRenderer.invoke(IPC.lightingFinishBake, projectId, jobId),
    cancelBake: (projectId, jobId) => ipcRenderer.invoke(IPC.lightingCancelBake, projectId, jobId),
    acknowledgeBake: (projectId, jobId) => ipcRenderer.invoke(IPC.lightingAcknowledgeBake, projectId, jobId),
    onBakeProgress: (callback) => {
      if (typeof callback !== 'function') throw new TypeError('回调必须是函数');
      const listener = (_event: Electron.IpcRendererEvent, value: Parameters<typeof callback>[0]) => callback(value);
      ipcRenderer.on(IPC.lightingBakeProgress, listener);
      return () => ipcRenderer.removeListener(IPC.lightingBakeProgress, listener);
    },
    clearBlender: () => ipcRenderer.invoke(IPC.lightingClearBlender)
  },
  mqtt: {
    connect: (projectId, sceneId, settings, password) => ipcRenderer.invoke(IPC.mqttConnect, projectId, sceneId, settings, password),
    listCredentials: (projectId, sceneId) => ipcRenderer.invoke(IPC.mqttCredentialsList, projectId, sceneId),
    listProjectCredentials: (projectId) => ipcRenderer.invoke(IPC.mqttCredentialsListProject, projectId),
    saveCredential: (projectId, sceneId, url, username, password) => ipcRenderer.invoke(IPC.mqttCredentialsSave, projectId, sceneId, url, username, password),
    removeCredential: (projectId, sceneId, credentialRef) => ipcRenderer.invoke(IPC.mqttCredentialsRemove, projectId, sceneId, credentialRef),
    disconnect: (projectId, sceneId) => ipcRenderer.invoke(IPC.mqttDisconnect, projectId, sceneId),
    startSimulator: (projectId, sceneId, settings) => ipcRenderer.invoke(IPC.mqttStartSimulator, projectId, sceneId, settings),
    stopSimulator: (projectId, sceneId) => ipcRenderer.invoke(IPC.mqttStopSimulator, projectId, sceneId),
    onMessage: (callback) => {
      if (typeof callback !== 'function') throw new TypeError('回调必须是函数');
      const listener = (_event: Electron.IpcRendererEvent, value: Parameters<typeof callback>[0]) => callback(value);
      ipcRenderer.on(IPC.mqttMessage, listener);
      return () => ipcRenderer.removeListener(IPC.mqttMessage, listener);
    },
    onStatus: (callback) => {
      if (typeof callback !== 'function') throw new TypeError('回调必须是函数');
      const listener = (_event: Electron.IpcRendererEvent, value: Parameters<typeof callback>[0]) => callback(value);
      ipcRenderer.on(IPC.mqttStatus, listener);
      return () => ipcRenderer.removeListener(IPC.mqttStatus, listener);
    },
    onObservation: (callback) => {
      if (typeof callback !== 'function') throw new TypeError('回调必须是函数');
      const listener = (_event: Electron.IpcRendererEvent, value: Parameters<typeof callback>[0]) => callback(value);
      ipcRenderer.on(IPC.mqttObservation, listener);
      return () => ipcRenderer.removeListener(IPC.mqttObservation, listener);
    }
  },
  simulation: {
    start: (projectId, sceneId, scenario) => ipcRenderer.invoke(IPC.simulationStart, projectId, sceneId, scenario),
    pause: (projectId, sceneId) => ipcRenderer.invoke(IPC.simulationPause, projectId, sceneId),
    resume: (projectId, sceneId) => ipcRenderer.invoke(IPC.simulationResume, projectId, sceneId),
    step: (projectId, sceneId, deltaSimMs) => deltaSimMs === undefined
      ? ipcRenderer.invoke(IPC.simulationStep, projectId, sceneId)
      : ipcRenderer.invoke(IPC.simulationStep, projectId, sceneId, deltaSimMs),
    reset: (projectId, sceneId) => ipcRenderer.invoke(IPC.simulationReset, projectId, sceneId),
    setSpeed: (projectId, sceneId, speed) => ipcRenderer.invoke(IPC.simulationSetSpeed, projectId, sceneId, speed),
    triggerFault: (projectId, sceneId, faultId, active) => ipcRenderer.invoke(IPC.simulationTriggerFault, projectId, sceneId, faultId, active),
    updateScenario: (projectId, sceneId, scenario) => ipcRenderer.invoke(IPC.simulationUpdateScenario, projectId, sceneId, scenario),
    getState: (projectId, sceneId) => ipcRenderer.invoke(IPC.simulationGetState, projectId, sceneId),
    onStatus: (callback) => {
      if (typeof callback !== 'function') throw new TypeError('回调必须是函数');
      const listener = (_event: Electron.IpcRendererEvent, value: Parameters<typeof callback>[0]) => callback(value);
      ipcRenderer.on(IPC.simulationStatus, listener);
      return () => ipcRenderer.removeListener(IPC.simulationStatus, listener);
    }
  },
  history: {
    getSettings: (projectId) => ipcRenderer.invoke(IPC.historyGetSettings, projectId),
    getCapabilities: (projectId, sceneId) => ipcRenderer.invoke(IPC.historyGetCapabilities, projectId, sceneId),
    getStorageStatus: (projectId) => ipcRenderer.invoke(IPC.historyGetStorageStatus, projectId),
    setSettings: (projectId, settings) => ipcRenderer.invoke(IPC.historySetSettings, projectId, settings),
    startRecording: (projectId, scene, runtimeAssets) => ipcRenderer.invoke(IPC.historyStartRecording, projectId, scene, runtimeAssets),
    stopRecording: (projectId, sceneId) => ipcRenderer.invoke(IPC.historyStopRecording, projectId, sceneId),
    startQuery: (query) => ipcRenderer.invoke(IPC.historyStartQuery, query),
    readPage: (queryId, cursor) => ipcRenderer.invoke(IPC.historyReadPage, queryId, cursor),
    dataVersion: (projectId) => ipcRenderer.invoke(IPC.historyDataVersion, projectId),
    cancel: (queryId) => ipcRenderer.invoke(IPC.historyCancel, queryId),
    onChanged: (callback) => {
      if (typeof callback !== 'function') throw new TypeError('回调必须是函数');
      const listener = (_event: Electron.IpcRendererEvent, value: Parameters<typeof callback>[0]) => callback(value);
      ipcRenderer.on(IPC.historyChanged, listener);
      return () => ipcRenderer.removeListener(IPC.historyChanged, listener);
    },
    listArchives: (projectId) => ipcRenderer.invoke(IPC.historyListArchives, projectId),
    listAudit: (projectId, sceneId, cursor) => ipcRenderer.invoke(IPC.historyListAudit, projectId, sceneId, cursor),
    removeRange: (query) => ipcRenderer.invoke(IPC.historyRemoveRange, query),
    purgeScene: (projectId, sceneId) => ipcRenderer.invoke(IPC.historyPurgeScene, projectId, sceneId),
    exportOffline: (options, operationId) => ipcRenderer.invoke(IPC.historyExportOffline, options, operationId),
    cancelExport: (projectId, operationId) => ipcRenderer.invoke(IPC.historyCancelExport, projectId, operationId),
    acknowledgeExport: (projectId, operationId) => ipcRenderer.invoke(IPC.historyAcknowledgeExport, projectId, operationId)
  },
  exports: {
    viewer: (options, operationId) => ipcRenderer.invoke(IPC.exportViewer, options, operationId),
    cancelViewer: (projectId, operationId) => ipcRenderer.invoke(IPC.exportCancelViewer, projectId, operationId),
    acknowledgeViewer: (projectId, operationId) => ipcRenderer.invoke(IPC.exportAcknowledgeViewer, projectId, operationId),
    onProgress: (callback) => {
      if (typeof callback !== 'function') throw new TypeError('回调必须是函数');
      const listener = (_event: Electron.IpcRendererEvent, value: Parameters<typeof callback>[0]) => callback(value);
      ipcRenderer.on(IPC.exportProgress, listener);
      return () => ipcRenderer.removeListener(IPC.exportProgress, listener);
    }
  },
  publish: {
    listConnections: () => ipcRenderer.invoke(IPC.publishListConnections),
    saveConnection: (input) => ipcRenderer.invoke(IPC.publishSaveConnection, input),
    removeConnection: (profileId) => ipcRenderer.invoke(IPC.publishRemoveConnection, profileId),
    testConnection: (target) => ipcRenderer.invoke(IPC.publishTestConnection, target),
    listRemoteProjects: (profileId, query) => query === undefined
      ? ipcRenderer.invoke(IPC.publishListRemoteProjects, profileId)
      : ipcRenderer.invoke(IPC.publishListRemoteProjects, profileId, query),
    createRemoteProject: (profileId, input) => ipcRenderer.invoke(IPC.publishCreateRemoteProject, profileId, input),
    getProjectBinding: (projectId, profileId) => ipcRenderer.invoke(IPC.publishGetProjectBinding, projectId, profileId),
    preflight: (request) => ipcRenderer.invoke(IPC.publishPreflight, request),
    start: (request) => ipcRenderer.invoke(IPC.publishStart, request),
    cancel: (projectId, operationId) => ipcRenderer.invoke(IPC.publishCancel, projectId, operationId),
    acknowledge: (projectId, operationId) => ipcRenderer.invoke(IPC.publishAcknowledge, projectId, operationId),
    discardResume: (projectId, profileId) => ipcRenderer.invoke(IPC.publishDiscardResume, projectId, profileId),
    openReleaseUrl: (profileId, webPreviewPath) => ipcRenderer.invoke(IPC.publishOpenReleaseUrl, profileId, webPreviewPath),
    previewAssetSync: (projectId, profileId, remoteProjectId) =>
      ipcRenderer.invoke(IPC.publishPreviewAssetSync, projectId, profileId, remoteProjectId),
    syncAssets: (request) => ipcRenderer.invoke(IPC.publishSyncAssets, request),
    onProgress: (callback) => {
      if (typeof callback !== 'function') throw new TypeError('回调必须是函数');
      const listener = (_event: Electron.IpcRendererEvent, value: Parameters<typeof callback>[0]) => callback(value);
      ipcRenderer.on(IPC.publishProgress, listener);
      return () => ipcRenderer.removeListener(IPC.publishProgress, listener);
    }
  }
};

contextBridge.exposeInMainWorld('twinStudio', bridge);
