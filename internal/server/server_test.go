package server

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"solaratlas/web"
)

func newTestServer(t *testing.T) *httptest.Server {
	t.Helper()
	srv, err := New(web.StaticFS)
	if err != nil {
		t.Fatalf("new server: %v", err)
	}
	srv.SetBuildInfo(BuildInfo{
		Version: "test-v1",
		Commit:  "abc1234",
		BuiltAt: "2026-12-31T00:00:00Z",
	})
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	return ts
}

func TestHealthAndUnknownAPI(t *testing.T) {
	ts := newTestServer(t)

	resp, err := http.Get(ts.URL + "/api/health")
	if err != nil {
		t.Fatalf("GET /api/health: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", resp.StatusCode)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.Contains(ct, "application/json") {
		t.Fatalf("expected JSON content type, got %q", ct)
	}

	var payload map[string]string
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		t.Fatalf("decode health JSON: %v", err)
	}
	if payload["status"] != "ok" || payload["version"] != "test-v1" || payload["commit"] != "abc1234" || payload["builtAt"] != "2026-12-31T00:00:00Z" {
		t.Fatalf("unexpected health payload: %+v", payload)
	}

	notFoundResp, err := http.Get(ts.URL + "/api/does-not-exist")
	if err != nil {
		t.Fatalf("GET unknown API: %v", err)
	}
	defer notFoundResp.Body.Close()

	if notFoundResp.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 for unknown /api route, got %d", notFoundResp.StatusCode)
	}
	if ct := notFoundResp.Header.Get("Content-Type"); !strings.Contains(ct, "application/json") {
		t.Fatalf("expected JSON 404 content type, got %q", ct)
	}
}

func TestEmbeddedStaticAssets(t *testing.T) {
	ts := newTestServer(t)

	// Root index.html + security headers
	rootResp, err := http.Get(ts.URL + "/")
	if err != nil {
		t.Fatalf("GET /: %v", err)
	}
	rootBody, _ := io.ReadAll(rootResp.Body)
	_ = rootResp.Body.Close()

	if rootResp.StatusCode != http.StatusOK {
		t.Fatalf("GET / status=%d, want 200", rootResp.StatusCode)
	}
	if ct := rootResp.Header.Get("Content-Type"); !strings.Contains(ct, "text/html") {
		t.Fatalf("GET / Content-Type=%q, want text/html", ct)
	}
	if !strings.Contains(string(rootBody), "SOLAR ATLAS") {
		t.Fatalf("GET / did not return expected index.html content")
	}
	if got := rootResp.Header.Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("X-Content-Type-Options=%q, want nosniff", got)
	}
	if got := rootResp.Header.Get("X-Frame-Options"); got != "DENY" {
		t.Fatalf("X-Frame-Options=%q, want DENY", got)
	}

	assetCases := []struct {
		path        string
		wantCT      string
		wantPrefix  []byte
		minBodySize int
	}{
		{path: "/styles/main.css", wantCT: "text/css", minBodySize: 100},
		{path: "/src/main.js", wantCT: "javascript", minBodySize: 100},
		{path: "/src/config/bodies.js", wantCT: "javascript", minBodySize: 500},
		{path: "/src/config/cities.js", wantCT: "javascript", minBodySize: 500},
		{path: "/src/math/orbits.js", wantCT: "javascript", minBodySize: 500},
		{path: "/src/engine/MultiPlanetEngine.js", wantCT: "javascript", minBodySize: 500},
		{path: "/src/engine/SunRenderer.js", wantCT: "javascript", minBodySize: 500},
		{path: "/src/engine/RingRenderer.js", wantCT: "javascript", minBodySize: 500},
		{path: "/src/engine/CometRenderer.js", wantCT: "javascript", minBodySize: 500},
		{path: "/src/terrain/QuadtreeGlobe.js", wantCT: "javascript", minBodySize: 500},
		{path: "/src/terrain/City3DTilesLayer.js", wantCT: "javascript", minBodySize: 500},
		{path: "/vendor/three.module.min.js", wantCT: "javascript", minBodySize: 10000},
		{path: "/vendor/three.core.min.js", wantCT: "javascript", minBodySize: 10000},
		{path: "/vendor/GLTFLoader.js", wantCT: "javascript", minBodySize: 10000},
		{path: "/vendor/DRACOLoader.js", wantCT: "javascript", minBodySize: 5000},
		{path: "/vendor/BufferGeometryUtils.js", wantCT: "javascript", minBodySize: 5000},
		{path: "/vendor/draco/draco_wasm_wrapper.js", wantCT: "javascript", minBodySize: 10000},
		{path: "/vendor/draco/draco_decoder.wasm", wantCT: "application/wasm", wantPrefix: []byte{0x00, 'a', 's', 'm'}, minBodySize: 50000},
		{path: "/assets/mercury_messenger_dem.png", wantCT: "image/png", wantPrefix: []byte{0x89, 'P', 'N', 'G'}, minBodySize: 100000},
		{path: "/assets/venus_magellan_dem.png", wantCT: "image/png", wantPrefix: []byte{0x89, 'P', 'N', 'G'}, minBodySize: 100000},
		{path: "/assets/moon_lola_dem.png", wantCT: "image/png", wantPrefix: []byte{0x89, 'P', 'N', 'G'}, minBodySize: 100000},
		{path: "/assets/mars_mola_dem.png", wantCT: "image/png", wantPrefix: []byte{0x89, 'P', 'N', 'G'}, minBodySize: 100000},
		{path: "/assets/phobos_hrsc_dem.png", wantCT: "image/png", wantPrefix: []byte{0x89, 'P', 'N', 'G'}, minBodySize: 50000},
		{path: "/assets/ceres_dawn_dem.png", wantCT: "image/png", wantPrefix: []byte{0x89, 'P', 'N', 'G'}, minBodySize: 100000},
		{path: "/assets/pluto_newhorizons_dem.png", wantCT: "image/png", wantPrefix: []byte{0x89, 'P', 'N', 'G'}, minBodySize: 100000},
		{path: "/assets/maps/jupiter_cassini.jpg", wantCT: "image/jpeg", wantPrefix: []byte{0xff, 0xd8, 0xff}, minBodySize: 50000},
		{path: "/assets/maps/saturn_cassini.jpg", wantCT: "image/jpeg", wantPrefix: []byte{0xff, 0xd8, 0xff}, minBodySize: 50000},
		{path: "/assets/maps/saturn_ring_alpha.png", wantCT: "image/png", wantPrefix: []byte{0x89, 'P', 'N', 'G'}, minBodySize: 5000},
		{path: "/assets/maps/pluto_newhorizons.jpg", wantCT: "image/jpeg", wantPrefix: []byte{0xff, 0xd8, 0xff}, minBodySize: 50000},
	}

	for _, tc := range assetCases {
		resp, err := http.Get(ts.URL + tc.path)
		if err != nil {
			t.Fatalf("GET %s: %v", tc.path, err)
		}
		body, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()

		if resp.StatusCode != http.StatusOK {
			t.Errorf("GET %s status=%d, want 200", tc.path, resp.StatusCode)
		}
		if ct := resp.Header.Get("Content-Type"); !strings.Contains(ct, tc.wantCT) {
			t.Errorf("GET %s Content-Type=%q, want substring %q", tc.path, ct, tc.wantCT)
		}
		if len(body) < tc.minBodySize {
			t.Errorf("GET %s body size=%d, want >= %d", tc.path, len(body), tc.minBodySize)
		}
		if len(tc.wantPrefix) > 0 && !bytes.HasPrefix(body, tc.wantPrefix) {
			t.Errorf("GET %s missing expected binary header prefix", tc.path)
		}
	}
}

func TestStaticEdgeCases(t *testing.T) {
	ts := newTestServer(t)

	// Directory listings must not be exposed
	for _, dirPath := range []string{"/src/", "/assets/", "/vendor/", "/styles/"} {
		resp, err := http.Get(ts.URL + dirPath)
		if err != nil {
			t.Fatalf("GET %s: %v", dirPath, err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusNotFound {
			t.Errorf("GET %s status=%d, want 404", dirPath, resp.StatusCode)
		}
	}

	// Missing static file must return 404 (not index.html)
	missingResp, err := http.Get(ts.URL + "/src/nonexistent.js")
	if err != nil {
		t.Fatalf("GET missing asset: %v", err)
	}
	_ = missingResp.Body.Close()
	if missingResp.StatusCode != http.StatusNotFound {
		t.Errorf("GET missing asset status=%d, want 404", missingResp.StatusCode)
	}

	// Non-GET/HEAD method on static asset returns 405
	postResp, err := http.Post(ts.URL+"/", "text/plain", strings.NewReader("hi"))
	if err != nil {
		t.Fatalf("POST /: %v", err)
	}
	_ = postResp.Body.Close()
	if postResp.StatusCode != http.StatusMethodNotAllowed {
		t.Errorf("POST / status=%d, want 405", postResp.StatusCode)
	}

	// HEAD requests succeed
	headResp, err := http.Head(ts.URL + "/assets/moon_lola_dem.png")
	if err != nil {
		t.Fatalf("HEAD asset: %v", err)
	}
	headBody, _ := io.ReadAll(headResp.Body)
	_ = headResp.Body.Close()
	if headResp.StatusCode != http.StatusOK || len(headBody) != 0 {
		t.Errorf("HEAD asset status=%d bodyLen=%d, want 200 and 0", headResp.StatusCode, len(headBody))
	}
}
