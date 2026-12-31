package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"solaratlas/internal/server"
	"solaratlas/web"
)

// Build metadata injected at compile time via -ldflags.
var (
	version = "dev"
	commit  = "unknown"
	builtAt = "unknown"
)

func main() {
	defaultAddr := envOrDefault("SOLARATLAS_ADDR", "0.0.0.0:8080")

	addr := flag.String("addr", defaultAddr, "HTTP listen address (use 0.0.0.0:8080 for local network access)")
	showVersion := flag.Bool("version", false, "Print build version metadata and exit")
	flag.Parse()

	if *showVersion {
		fmt.Printf("solaratlas version=%s commit=%s builtAt=%s\n", version, commit, builtAt)
		return
	}

	srv, err := server.New(web.StaticFS)
	if err != nil {
		log.Fatalf("initialize server: %v", err)
	}
	srv.SetBuildInfo(server.BuildInfo{
		Version: version,
		Commit:  commit,
		BuiltAt: builtAt,
	})

	httpServer := &http.Server{
		Addr:              *addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	ln, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Fatalf("listen on %s: %v", *addr, err)
	}

	printStartupBanner(ln.Addr().String())

	errCh := make(chan error, 1)
	go func() {
		errCh <- httpServer.Serve(ln)
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)

	select {
	case sig := <-sigCh:
		log.Printf("received %s, shutting down gracefully...", sig)
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := httpServer.Shutdown(ctx); err != nil {
			log.Printf("shutdown error: %v", err)
		}
	case err := <-errCh:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("server error: %v", err)
		}
	}
}

func envOrDefault(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func printStartupBanner(listenAddr string) {
	host, port, err := net.SplitHostPort(listenAddr)
	if err != nil {
		log.Printf("Solar Atlas running at http://%s", listenAddr)
		return
	}

	fmt.Println("====================================================")
	fmt.Println("  Solar Atlas is running!")
	fmt.Printf("  Version        : %s (%s)\n", version, commit)
	if host == "" || host == "0.0.0.0" || host == "::" {
		fmt.Printf("  Local access   : http://localhost:%s\n", port)
		for _, ip := range localLANIPs() {
			fmt.Printf("  Network access : http://%s:%s\n", ip, port)
		}
	} else {
		fmt.Printf("  Listening at   : http://%s\n", listenAddr)
	}
	fmt.Println("====================================================")
}

func localLANIPs() []string {
	ifaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	var ips []string
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			var ip net.IP
			switch v := a.(type) {
			case *net.IPNet:
				ip = v.IP
			case *net.IPAddr:
				ip = v.IP
			}
			if ip == nil || ip.IsLoopback() {
				continue
			}
			if v4 := ip.To4(); v4 != nil {
				ips = append(ips, v4.String())
			}
		}
	}
	return ips
}
