```
The `patches` option needs linked mode, which `linked: false` turns off. A patch build's id is a hash of its browser build, which only a linked build sees, so unlinked builds would all share one id and accept each other's pages. Remove `linked: false`.
```
