package server

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"
)

func init() {
	_ = mime.AddExtensionType(".wasm", "application/wasm")
}

// BuildInfo holds optional build metadata reported by GET /api/health.
type BuildInfo struct {
	Version string `json:"version"`
	Commit  string `json:"commit"`
	BuiltAt string `json:"builtAt"`
}

// Server serves the embedded Solar Atlas frontend assets and backend endpoints.
type Server struct {
	staticFS  fs.FS
	mux       *http.ServeMux
	buildInfo BuildInfo
}

// New constructs a Server backed by the embedded static filesystem.
func New(staticFS fs.FS) (*Server, error) {
	sub, err := fs.Sub(staticFS, "static")
	if err != nil {
		return nil, fmt.Errorf("load static assets: %w", err)
	}
	f, err := sub.Open("index.html")
	if err != nil {
		return nil, fmt.Errorf("verify embedded index.html: %w", err)
	}
	_ = f.Close()

	s := &Server{
		staticFS: sub,
		mux:      http.NewServeMux(),
		buildInfo: BuildInfo{
			Version: "dev",
			Commit:  "unknown",
			BuiltAt: "unknown",
		},
	}
	s.routes()
	return s, nil
}

// SetBuildInfo configures build metadata returned by GET /api/health.
func (s *Server) SetBuildInfo(info BuildInfo) {
	if v := strings.TrimSpace(info.Version); v != "" {
		s.buildInfo.Version = v
	}
	if v := strings.TrimSpace(info.Commit); v != "" {
		s.buildInfo.Commit = v
	}
	if v := strings.TrimSpace(info.BuiltAt); v != "" {
		s.buildInfo.BuiltAt = v
	}
}

// Handler returns the root http.Handler with standard security headers.
func (s *Server) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "same-origin")
		s.mux.ServeHTTP(w, r)
	})
}

func (s *Server) routes() {
	s.mux.HandleFunc("GET /api/health", s.handleHealth)

	// Catch-all for unknown /api routes so they return JSON 404 instead of HTML.
	s.mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "endpoint not found"})
	})

	fileServer := http.FileServer(http.FS(s.staticFS))
	s.mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if r.URL.Path == "/" {
			fileServer.ServeHTTP(w, r)
			return
		}

		cleanPath := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		if cleanPath == "" {
			fileServer.ServeHTTP(w, r)
			return
		}

		f, err := s.staticFS.Open(cleanPath)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		info, statErr := f.Stat()
		_ = f.Close()
		if statErr != nil || info.IsDir() {
			http.NotFound(w, r)
			return
		}

		fileServer.ServeHTTP(w, r)
	})
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{
		"status":  "ok",
		"version": s.buildInfo.Version,
		"commit":  s.buildInfo.Commit,
		"builtAt": s.buildInfo.BuiltAt,
	})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
