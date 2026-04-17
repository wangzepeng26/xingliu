# AI Studio Canvas Project

## Architecture Updates

### 1. Firebase Cloud Storage Integration
- **Problem**: Previously, images and videos were converted to Base64 strings and stored directly in Firestore documents. This quickly exhausted the Firestore free tier write quota (20,000 writes/day) and caused database bloat, as Firestore limits documents to 1MB.
- **Solution**: Implemented true file storage using Firebase Cloud Storage.
- **Implementation**: 
  - Updated `src/utils/mediaStore.ts` to upload Base64 data to Firebase Storage using `uploadString`.
  - The `saveMedia` function now returns a public download URL instead of a local reference.
  - The `loadMedia` function fetches the URL. It also caches the Base64 data in IndexedDB (`idb-keyval`) for fast local access and offline support.
  - The `deleteMedia` function removes the file from Firebase Storage and the local IndexedDB cache.

### 2. Firestore Write Optimization (Debouncing)
- **Problem**: Every node movement, text input blur, or state change triggered an immediate `setDoc` write to Firestore. Dragging a node could result in dozens of writes per second, rapidly depleting the daily quota.
- **Solution**: Introduced debouncing for Firestore writes to batch rapid updates.
- **Implementation**:
  - Created `src/utils/dbUtils.ts` with `debouncedUpdateNodeData` (1000ms delay) and `debouncedUpdateNodePosition` (500ms delay).
  - Replaced direct `setDoc` calls in `updateNodeData` across all node components (`ImageNode`, `VideoNode`, `TextNode`, `AITextGeneratorNode`, `AIVideoGeneratorNode`, `AIImageGeneratorNode`, `AgentNode`, `PresetGroupNode`).
  - Replaced direct `setDoc` calls for position updates in `CanvasPage.tsx` (`onNodesChange`, `onNodeDragStop`).
  - This reduces the number of writes from potentially hundreds per minute to just a few effective writes after the user finishes interacting.

### 3. Local-First Architecture (IndexedDB Caching)
- **Problem**: Fetching large videos and images from the cloud on every page reload consumes significant bandwidth and slows down the user experience.
- **Solution**: Implemented a local-first caching strategy using the browser's IndexedDB.
- **Implementation**:
  - Leveraged `idb-keyval` in `src/utils/mediaStore.ts`.
  - **Write-through cache**: When media is generated and saved via `saveMedia`, it is simultaneously uploaded to Firebase Storage and cached locally in IndexedDB.
  - **Read-through cache**: When `loadMedia` is called with a cloud URL, it first checks IndexedDB. If found, it instantly returns the local data. If not found (e.g., on a new device), it fetches the media from the cloud, converts it, and caches it in IndexedDB for all subsequent loads.
  - This ensures near-instantaneous load times for previously viewed media and drastically reduces cloud egress bandwidth.

## Next Steps
- Monitor Firestore usage to ensure the quota issue is fully resolved.
- Consider implementing a manual "Save" button for complex workflows if automatic debounced saving still proves too frequent.
- Further optimize IndexedDB caching for larger video files if local storage limits become an issue.
