package providers

import (
	"errors"
	"net"
	"net/http"
	"net/http/httptrace"
	"regexp"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/basketikun/infinite-canvas/ai"
)

var videoRequestID = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,128}$`)

func newVideoHTTPClient() *http.Client {
	return &http.Client{Timeout: 60 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

type videoSubmissionTrace struct {
	gettingConn, gotConn, startedTLS atomic.Bool
}

func traceVideoSubmission(req *http.Request) (*http.Request, *videoSubmissionTrace) {
	trace := &videoSubmissionTrace{}
	// The task worker owns POST retries. Once a connection exists, an error
	// cannot establish that the provider did not receive the request.
	req.GetBody = nil
	return req.WithContext(httptrace.WithClientTrace(req.Context(), &httptrace.ClientTrace{
		GetConn:           func(string) { trace.gettingConn.Store(true) },
		GotConn:           func(httptrace.GotConnInfo) { trace.gotConn.Store(true) },
		TLSHandshakeStart: func() { trace.startedTLS.Store(true) },
	})), trace
}

func (trace *videoSubmissionTrace) retryStage(err error) string {
	if trace == nil || !trace.gettingConn.Load() || trace.gotConn.Load() {
		return ""
	}
	return videoPreSendRetryStage(err, trace.startedTLS.Load())
}

func videoSubmissionResponse(resp *http.Response, apiKey string, providerHeader string) ai.VideoSubmissionResponse {
	result := ai.VideoSubmissionResponse{HTTPStatus: resp.StatusCode}
	for _, header := range []string{"X-Request-ID", providerHeader, "X-Trace-ID", "Request-ID", "CF-Ray"} {
		id := resp.Header.Get(header)
		if videoRequestID.MatchString(id) && !strings.Contains(id, apiKey) {
			result.RequestID = id
			break
		}
	}
	return result
}

func videoPreSendRetryStage(err error, startedTLS bool) string {
	var dns *net.DNSError
	if errors.As(err, &dns) {
		if dns.Timeout() || dns.Temporary() {
			return "dns"
		}
		return ""
	}
	var networkError net.Error
	timeout := errors.As(err, &networkError) && networkError.Timeout()
	if startedTLS {
		if timeout {
			return "tls"
		}
		return ""
	}
	if timeout || errors.Is(err, syscall.ECONNREFUSED) || errors.Is(err, syscall.ECONNRESET) ||
		errors.Is(err, syscall.ENETUNREACH) || errors.Is(err, syscall.EHOSTUNREACH) {
		return "connect"
	}
	return ""
}
