package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"database/sql"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/go-sql-driver/mysql"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"
)

type settings struct {
	Host, Port, User, Password, DB, AuthSource                                           string
	Timeout, Pool                                                                        int
	SSH                                                                                  bool
	JumpHost, JumpPort, JumpUser, Method, JumpPassword, KeyFile, Passphrase, Fingerprint string
	TLSMode, CA, Cert, CertKey, ServerName                                               string
}

func (s settings) tunnel(ctx context.Context) (*ssh.Client, error) {
	var auth ssh.AuthMethod
	if s.Method == "key" {
		data, err := os.ReadFile(s.KeyFile)
		if err != nil {
			return nil, err
		}
		var signer ssh.Signer
		if s.Passphrase != "" {
			signer, err = ssh.ParsePrivateKeyWithPassphrase(data, []byte(s.Passphrase))
		} else {
			signer, err = ssh.ParsePrivateKey(data)
		}
		if err != nil {
			return nil, err
		}
		auth = ssh.PublicKeys(signer)
	} else {
		auth = ssh.Password(s.JumpPassword)
	}
	var verify ssh.HostKeyCallback
	if s.Fingerprint != "" {
		verify = func(_ string, _ net.Addr, key ssh.PublicKey) error {
			if ssh.FingerprintSHA256(key) != s.Fingerprint {
				return fmt.Errorf("SSH host fingerprint mismatch")
			}
			return nil
		}
	} else {
		home, err := os.UserHomeDir()
		if err != nil {
			return nil, err
		}
		verify, err = knownhosts.New(filepath.Join(home, ".ssh", "known_hosts"))
		if err != nil {
			return nil, fmt.Errorf("provide the SSH host fingerprint or configure known_hosts: %w", err)
		}
	}
	addr := net.JoinHostPort(s.JumpHost, s.JumpPort)
	raw, err := new(net.Dialer).DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, err
	}
	if deadline, ok := ctx.Deadline(); ok {
		raw.SetDeadline(deadline)
	}
	client, chans, requests, err := ssh.NewClientConn(raw, addr, &ssh.ClientConfig{User: s.JumpUser, Auth: []ssh.AuthMethod{auth}, HostKeyCallback: verify})
	if err != nil {
		raw.Close()
		return nil, err
	}
	raw.SetDeadline(time.Time{})
	return ssh.NewClient(client, chans, requests), nil
}

func (s settings) tlsConfig() (*tls.Config, error) {
	if s.TLSMode != "verify" {
		return nil, nil
	}
	cfg := &tls.Config{MinVersion: tls.VersionTLS12, ServerName: s.ServerName}
	if s.CA != "" {
		pem, err := os.ReadFile(s.CA)
		if err != nil {
			return nil, err
		}
		cfg.RootCAs = x509.NewCertPool()
		if !cfg.RootCAs.AppendCertsFromPEM(pem) {
			return nil, fmt.Errorf("CA file must contain PEM certificates")
		}
	}
	if s.Cert != "" || s.CertKey != "" {
		pair, err := tls.LoadX509KeyPair(s.Cert, s.CertKey)
		if err != nil {
			return nil, err
		}
		cfg.Certificates = []tls.Certificate{pair}
	}
	return cfg, nil
}

func (s settings) address() string { return net.JoinHostPort(strings.Trim(s.Host, "[]"), s.Port) }

func open(ctx context.Context, req request) (*connection, error) {
	s := req.Settings
	if s.Pool == 0 {
		s.Pool = 4
	}
	if s.Pool < 1 || s.Pool > 100 {
		return nil, fmt.Errorf("pool size must be 1–100")
	}
	secure, err := s.tlsConfig()
	if err != nil {
		return nil, err
	}
	c := &connection{driver: req.Driver}
	if s.SSH {
		c.jump, err = s.tunnel(ctx)
		if err != nil {
			return nil, fmt.Errorf("SSH: %w", err)
		}
	}
	err = c.start(ctx, req, s, secure)
	if err != nil {
		c.close()
		return nil, err
	}
	return c, nil
}

func (c *connection) start(ctx context.Context, req request, s settings, secure *tls.Config) error {
	switch c.driver {
	case "mysql":
		cfg := mysql.NewConfig()
		if req.URI != "" {
			var err error
			cfg, err = mysql.ParseDSN(req.URI)
			if err != nil {
				return err
			}
		} else {
			cfg.Net = "tcp"
			cfg.Addr = s.address()
			cfg.User = s.User
			cfg.Passwd = s.Password
			cfg.DBName = s.DB
		}
		if c.jump != nil {
			cfg.DialFunc = sshDialer{c.jump}.DialContext
		}
		if secure != nil {
			cfg.TLS = secure
			cfg.TLSConfig = ""
			cfg.AllowFallbackToPlaintext = false
		}
		connector, err := mysql.NewConnector(cfg)
		if err != nil {
			return err
		}
		c.sql = sql.OpenDB(connector)
	case "postgres":
		uri := req.URI
		if uri == "" {
			u := url.URL{Scheme: "postgresql", Host: s.address(), User: url.UserPassword(s.User, s.Password), Path: "/" + s.DB}
			uri = u.String()
		}
		cfg, err := pgx.ParseConfig(uri)
		if err != nil {
			return err
		}
		if c.jump != nil {
			cfg.DialFunc = sshDialer{c.jump}.DialContext
			cfg.LookupFunc = func(_ context.Context, host string) ([]string, error) { return []string{host}, nil }
		}
		if secure != nil {
			if secure.ServerName == "" {
				secure.ServerName = cfg.Host
			}
			cfg.TLSConfig = secure
			cfg.Fallbacks = nil
		}
		c.pgConfig = cfg
		c.pgSlots = make(chan struct{}, s.Pool)
		c.sql = stdlib.OpenDB(*cfg)
	case "mongo":
		opts := options.Client()
		if req.URI != "" {
			opts.ApplyURI(req.URI)
		} else {
			opts.SetHosts([]string{s.address()})
			if s.User != "" {
				source := s.AuthSource
				if source == "" {
					source = s.DB
				}
				if source == "" {
					source = "admin"
				}
				opts.SetAuth(options.Credential{Username: s.User, Password: s.Password, PasswordSet: true, AuthSource: source})
			}
		}
		if c.jump != nil {
			opts.SetDialer(sshDialer{c.jump})
		}
		if secure != nil {
			opts.SetTLSConfig(secure)
		}
		if req.Settings.Pool > 0 {
			opts.SetMaxPoolSize(uint64(s.Pool))
		}
		if deadline, ok := ctx.Deadline(); ok {
			opts.SetServerSelectionTimeout(time.Until(deadline))
		}
		client, err := mongo.Connect(opts)
		if err != nil {
			return err
		}
		c.mongo = client
		return client.Ping(ctx, nil)
	default:
		return fmt.Errorf("unsupported database driver")
	}
	c.sql.SetMaxOpenConns(s.Pool)
	// Keep SQL sessions isolated between editor runs.
	c.sql.SetMaxIdleConns(0)
	return c.sql.PingContext(ctx)
}

// SSH channels lack deadlines. A pipe gives each driver cancellable reads and writes.
type sshDialer struct{ client *ssh.Client }

func (d sshDialer) DialContext(ctx context.Context, network, address string) (net.Conn, error) {
	remote, err := d.client.DialContext(ctx, network, address)
	if err != nil {
		return nil, err
	}
	local, bridge := net.Pipe()
	relay := func(dst, src net.Conn) {
		defer dst.Close()
		defer src.Close()
		_, _ = io.Copy(dst, src)
	}
	go relay(remote, bridge)
	go relay(bridge, remote)
	return local, nil
}
