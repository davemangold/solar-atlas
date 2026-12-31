package web

import "embed"

// StaticFS embeds the Solar Atlas frontend HTML, CSS, JavaScript modules,
// vendored Three.js files, and global planetary DEM assets into the binary.
//
//go:embed static
var StaticFS embed.FS
