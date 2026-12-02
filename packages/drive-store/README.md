# Drive store

`deleteNotebookAsset` records a deletion request. An asset still used by the current notebook or one of its retained content versions keeps its ID mapping and bytes, so restoring a version can resolve the original asset. Repeated deletion requests return `false`. A later content write, version eviction, or version restoration removes a pending asset once its last notebook reference disappears. Blob cleanup then checks file, version, and notebook-asset rows before unlinking shared bytes. Purging the notebook removes its versions and every asset mapping immediately.

The schema adds `notebook_assets.pending_delete` in version 2. Opening a version 1 store adds the column without replacing its existing rows.

`adoptConvertedContent` takes the content revision read before page-side conversion. Existing inline content wins unchanged. If inline content is absent, adoption requires a matching revision, including after restoring an unconverted version.

Rejected uploads clean a safely identified staged file even when another argument is malformed. Cleanup accepts only a UUID path under the trusted staging directory and removes only the original regular-file inode.
