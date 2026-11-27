package providers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/basketikun/infinite-canvas/ai"
)

const maiziVideoBaseURL = "https://www.maizitech.ai/v1"

var maiziVideoRequestID = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,128}$`)

type maiziVideoProvider struct {
	config     maiziConfig
	client     *http.Client
	definition maiziVideoModelDefinition
}

func newMaiziVideoProvider(raw json.RawMessage, definition maiziVideoModelDefinition) (*maiziVideoProvider, error) {
	var config maiziConfig
	if json.Unmarshal(raw, &config) != nil {
		return nil, maiziError{"视频供应商配置无效"}
	}
	config.APIKey = strings.TrimSpace(config.APIKey)
	config.Model = strings.TrimSpace(config.Model)
	if config.APIKey == "" || config.Model == "" {
		return nil, maiziError{"请填写视频供应商 API Key 和模型名称"}
	}
	if definition.Model != "" && config.Model != definition.Model {
		return nil, maiziError{fmt.Sprintf("%s 模型名称必须为 %s", strings.TrimPrefix(definition.Name, "MaiziAI "), definition.Model)}
	}
	return &maiziVideoProvider{config: config, client: newMaiziVideoHTTPClient(), definition: definition}, nil
}

func newMaiziVideoHTTPClient() *http.Client {
	return &http.Client{Timeout: 60 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

func (p *maiziVideoProvider) CreateVideo(ctx context.Context, r ai.VideoRequest) (ai.VideoTask, error) {
	schema := p.definition.Schema
	if r.Mode != "" && r.Mode != "draft" && r.Mode != "final" || (r.Mode != "" && !schema.SupportsDraft) {
		return ai.VideoTask{}, &ai.VideoSubmissionError{Message: "当前模型不支持该视频生成模式"}
	}
	if r.Mode == "final" {
		if r.DraftTaskID == "" {
			return ai.VideoTask{}, &ai.VideoSubmissionError{Message: "请选择已完成的样片"}
		}
		body, _ := json.Marshal(map[string]any{"model": p.config.Model, "draft_task_id": r.DraftTaskID, "resolution": "1080p", "output_format": "mp4"})
		return p.request(ctx, http.MethodPost, "/videos/generations", body, true)
	}
	duration, err := strconv.Atoi(r.Seconds)
	if err != nil || duration < schema.MinDuration || duration > schema.MaxDuration {
		return ai.VideoTask{}, &ai.VideoSubmissionError{Message: fmt.Sprintf("视频时长必须为 %d 至 %d 秒整数", schema.MinDuration, schema.MaxDuration)}
	}
	if strings.TrimSpace(r.Prompt) == "" || strings.TrimSpace(r.Size) == "" || strings.TrimSpace(r.Resolution) == "" {
		return ai.VideoTask{}, &ai.VideoSubmissionError{Message: "视频提示词、比例和分辨率不能为空"}
	}
	if !schema.AllowsResolution(r.Resolution) || !schema.AllowsAspectRatio(r.Size) {
		return ai.VideoTask{}, &ai.VideoSubmissionError{Message: "请选择当前模型支持的分辨率和比例"}
	}
	if schema.MaxReferenceMedia > 0 && len(r.ImageURLs)+len(r.VideoURLs) > schema.MaxReferenceMedia {
		return ai.VideoTask{}, &ai.VideoSubmissionError{Message: fmt.Sprintf("参考图片和视频合计最多 %d 个", schema.MaxReferenceMedia)}
	}
	if len(r.ImageURLs) > schema.MaxReferenceImages || len(r.VideoURLs) > schema.MaxReferenceVideos || len(r.References) > 0 {
		return ai.VideoTask{}, &ai.VideoSubmissionError{Message: fmt.Sprintf("视频最多支持 %d 张图片和 %d 个视频，参考素材必须使用远端地址", schema.MaxReferenceImages, schema.MaxReferenceVideos)}
	}
	for _, refs := range [][]string{r.ImageURLs, r.VideoURLs} {
		for _, ref := range refs {
			u, e := url.Parse(ref)
			if e != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil {
				return ai.VideoTask{}, &ai.VideoSubmissionError{Message: "参考素材地址无效"}
			}
		}
	}
	if p.definition.Model == maiziMagi2Model {
		return p.createMagi2Video(ctx, r, duration)
	}
	payload := struct {
		Model         string   `json:"model"`
		Prompt        string   `json:"prompt"`
		Duration      int      `json:"duration"`
		Size          string   `json:"size"`
		Resolution    string   `json:"resolution"`
		GenerateAudio bool     `json:"generate_audio"`
		ImageURLs     []string `json:"image_urls,omitempty"`
		VideoURLs     []string `json:"video_urls,omitempty"`
		Draft         bool     `json:"draft,omitempty"`
		OutputFormat  string   `json:"output_format,omitempty"`
	}{Model: p.config.Model, Prompt: r.Prompt, Duration: duration, Size: r.Size, Resolution: r.Resolution, GenerateAudio: r.GenerateAudio, ImageURLs: r.ImageURLs, VideoURLs: r.VideoURLs}
	if r.Mode == "draft" && r.Resolution != "480p" {
		return ai.VideoTask{}, &ai.VideoSubmissionError{Message: "样片分辨率必须为 480p"}
	}
	payload.OutputFormat = p.definition.OutputFormat
	if schema.SupportsDraft {
		payload.Draft = r.Mode == "draft"
	}
	body, _ := json.Marshal(payload)
	return p.request(ctx, http.MethodPost, "/videos/generations", body, true)
}

func (p *maiziVideoProvider) createMagi2Video(ctx context.Context, request ai.VideoRequest, duration int) (ai.VideoTask, error) {
	type imageRole struct {
		URL  string `json:"url"`
		Role string `json:"role"`
	}
	payload := struct {
		Model          string      `json:"model"`
		Prompt         string      `json:"prompt"`
		Duration       int         `json:"duration"`
		AspectRatio    string      `json:"aspect_ratio"`
		Resolution     string      `json:"resolution"`
		GenerateAudio  bool        `json:"generate_audio"`
		ImageURLs      []string    `json:"image_urls,omitempty"`
		VideoURLs      []string    `json:"video_urls,omitempty"`
		ImageWithRoles []imageRole `json:"image_with_roles,omitempty"`
		ReferenceMode  string      `json:"omni_reference_task_type,omitempty"`
	}{
		Model: p.config.Model, Prompt: request.Prompt, Duration: duration, AspectRatio: request.Size,
		Resolution: request.Resolution, GenerateAudio: request.GenerateAudio, VideoURLs: request.VideoURLs,
	}
	if len(request.ImageURLs)+len(request.VideoURLs) > 0 {
		payload.ReferenceMode = "reference"
	}
	if len(request.VideoURLs) > 0 {
		payload.ImageURLs = request.ImageURLs
	} else {
		// Without a reference role Maizi may interpret a single image as the first frame.
		for _, address := range request.ImageURLs {
			payload.ImageWithRoles = append(payload.ImageWithRoles, imageRole{URL: address, Role: "reference_image"})
		}
	}
	body, _ := json.Marshal(payload)
	return p.request(ctx, http.MethodPost, "/videos/generations", body, true)
}

type maiziVideoTaskIdentity struct {
	ID     string          `json:"id"`
	TaskID json.RawMessage `json:"task_id"`
}

func (p *maiziVideoProvider) responseTaskID(value maiziVideoTaskIdentity) string {
	id := strings.TrimSpace(value.ID)
	if p.definition.Model != maiziMagi2Model || len(value.TaskID) == 0 {
		return id
	}
	var alias string
	if json.Unmarshal(value.TaskID, &alias) != nil {
		return ""
	}
	alias = strings.TrimSpace(alias)
	if id == "" {
		return alias
	}
	if alias != "" && alias != id {
		return ""
	}
	return id
}

func (p *maiziVideoProvider) GetVideo(ctx context.Context, id string) (ai.VideoTask, error) {
	if strings.TrimSpace(id) == "" {
		return ai.VideoTask{}, maiziError{"视频任务 ID 不能为空"}
	}
	task, err := p.request(ctx, http.MethodGet, "/tasks/"+url.PathEscape(id), nil, false)
	if err == nil && task.ID != id {
		return ai.VideoTask{}, &ai.TaskQueryError{Kind: ai.TaskIssueUnknown, Message: "视频供应商返回不匹配的任务 ID，请确认原任务"}
	}
	return task, err
}

// Result media is streamed into managed storage by the task worker.

func (p *maiziVideoProvider) request(ctx context.Context, method, path string, body []byte, create bool) (ai.VideoTask, error) {
	var submissionResponse ai.VideoSubmissionResponse
	fail := func(message string, uncertain bool, stage string) (ai.VideoTask, error) {
		if create {
			return ai.VideoTask{}, &ai.VideoSubmissionError{Message: message, Uncertain: uncertain, Stage: stage, Response: submissionResponse}
		}
		return ai.VideoTask{}, maiziError{message}
	}
	req, err := http.NewRequestWithContext(ctx, method, maiziVideoBaseURL+path, bytes.NewReader(body))
	if err != nil {
		return fail("无法创建视频请求", false, "prepare")
	}
	req.Header.Set("Authorization", "Bearer "+p.config.APIKey)
	req.Header.Set("Content-Type", "application/json")
	var gettingConn, gotConn, startedTLS atomic.Bool
	if create {
		// The worker owns POST retries. A connection once obtained is enough to
		// treat a later error as ambiguous, even if the write hook never ran.
		req.GetBody = nil
		req = req.WithContext(httptrace.WithClientTrace(req.Context(), &httptrace.ClientTrace{
			GetConn:           func(string) { gettingConn.Store(true) },
			GotConn:           func(httptrace.GotConnInfo) { gotConn.Store(true) },
			TLSHandshakeStart: func() { startedTLS.Store(true) },
		}))
	}
	resp, err := p.client.Do(req)
	if err != nil {
		if create && gettingConn.Load() && !gotConn.Load() {
			if stage := maiziVideoPreSendRetryStage(err, startedTLS.Load()); stage != "" {
				return ai.VideoTask{}, &ai.VideoSubmissionError{
					Message: "未能连接 Maizi", RetryableBeforeSend: true, Stage: stage,
				}
			}
		}
		return fail("视频供应商请求失败，提交结果可能不确定", true, "send_or_receive")
	}
	defer resp.Body.Close()
	if create {
		submissionResponse.HTTPStatus = resp.StatusCode
		for _, header := range []string{"X-Request-ID", "X-Maizi-Request-ID", "X-Trace-ID", "Request-ID", "CF-Ray"} {
			id := resp.Header.Get(header)
			if maiziVideoRequestID.MatchString(id) && !strings.Contains(id, p.config.APIKey) {
				submissionResponse.RequestID = id
				break
			}
		}
	}
	const limit = 1 << 20
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		message := fmt.Sprintf("视频供应商返回 HTTP %d", resp.StatusCode)
		complete := err == nil && len(data) <= limit
		if complete {
			message = maiziUpstreamError(resp.StatusCode, data).Error()
		}
		if !create {
			return ai.VideoTask{}, ai.NewTaskQueryError(resp.StatusCode, (&maiziProvider{config: p.config}).safeSubmissionReason(message, ai.ImageRequest{}, nil, nil))
		}
		return fail(message, !complete || !maiziExplicitSubmissionRejection(resp.StatusCode, data), "http_response")
	}
	if err != nil || len(data) > limit {
		return fail("视频供应商响应读取失败", true, "read_response")
	}
	if create {
		var receipt struct {
			maiziVideoTaskIdentity
			Status json.RawMessage `json:"status"`
		}
		decodeErr := json.Unmarshal(data, &receipt)
		id := p.responseTaskID(receipt.maiziVideoTaskIdentity)
		if decodeErr != nil || id == "" {
			if maiziExplicitSubmissionRejection(resp.StatusCode, data) {
				return fail(maiziUpstreamError(resp.StatusCode, data).Error(), false, "http_response")
			}
			return fail("视频供应商返回无效任务响应", true, "decode_response")
		}
		task := ai.VideoTask{ID: id, SubmissionResponse: submissionResponse}
		// The ID is the receipt. Status and results can be read by querying it.
		if json.Unmarshal(receipt.Status, &task.Status) == nil && task.Status == "violation" {
			task.Status = "failed"
		}
		return task, nil
	}
	var wire struct {
		maiziVideoTaskIdentity
		Status     string          `json:"status"`
		Progress   int             `json:"progress"`
		ResultURLs []string        `json:"result_urls"`
		Cost       json.RawMessage `json:"cost"`
		Currency   string          `json:"currency"`
		Error      string          `json:"error_msg"`
		Details    json.RawMessage `json:"error"`
	}
	decodeErr := json.Unmarshal(data, &wire)
	id := p.responseTaskID(wire.maiziVideoTaskIdentity)
	if decodeErr != nil || id == "" {
		return ai.VideoTask{}, maiziError{"视频供应商返回无效任务响应"}
	}
	violation := wire.Status == "violation"
	if violation {
		wire.Status = "failed"
	}
	switch wire.Status {
	case "pending", "queued", "processing", "running", "completed", "failed", "cancelled", "canceled":
	default:
		return ai.VideoTask{}, &ai.TaskQueryError{Kind: ai.TaskIssueUnknown, Message: "视频供应商返回未知任务状态，请确认原任务"}
	}
	if wire.Status == "completed" && len(wire.ResultURLs) == 0 {
		return ai.VideoTask{}, maiziError{"视频供应商返回空视频结果"}
	}
	for _, raw := range wire.ResultURLs {
		u, e := url.Parse(raw)
		if e != nil || u.Scheme != "https" || u.Host == "" || u.User != nil {
			return ai.VideoTask{}, maiziError{"视频供应商返回无效视频地址"}
		}
	}
	cost := ""
	if len(wire.Cost) > 0 && string(wire.Cost) != "null" {
		if json.Unmarshal(wire.Cost, &cost) != nil {
			var n json.Number
			if json.Unmarshal(wire.Cost, &n) != nil {
				return ai.VideoTask{}, maiziError{"视频供应商费用响应无效"}
			}
			cost = n.String()
		}
	}
	if wire.Progress < 0 {
		wire.Progress = 0
	}
	if wire.Progress > 100 {
		wire.Progress = 100
	}
	safeError := ""
	if violation {
		safeError = "视频内容未通过供应商审核"
	} else if p.definition.Model == maiziMagi2Model && wire.Status == "failed" {
		var detail struct {
			Message string `json:"message"`
		}
		safeError = "视频供应商生成失败"
		if json.Unmarshal(wire.Details, &detail) == nil && strings.TrimSpace(detail.Message) != "" {
			safeError = safeMaiziReason(detail.Message, safeError, p.config.APIKey)
		}
	} else if wire.Error != "" {
		safeError = "视频供应商生成失败"
		if p.definition.Schema.SupportsDraft && (strings.Contains(strings.ToLower(wire.Error), "expired") || strings.Contains(wire.Error, "过期")) {
			safeError = "样片已过期，请重新生成样片后再生成正式片"
		}
	}
	return ai.VideoTask{ID: id, Status: wire.Status, Progress: wire.Progress, ResultURLs: wire.ResultURLs, Cost: cost, Currency: wire.Currency, Error: safeError}, nil
}

func maiziVideoPreSendRetryStage(err error, startedTLS bool) string {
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

var _ ai.VideoGenerator = (*maiziVideoProvider)(nil)
var _ error = (*ai.VideoSubmissionError)(nil)
