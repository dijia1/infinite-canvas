package service

import (
	"context"
	"strings"
)

type portalUserContextKey struct{}

type PortalUser struct {
	UID      string   `json:"uid"`
	Username string   `json:"username"`
	Roles    []string `json:"roles"`
}

func WithPortalUser(ctx context.Context, user PortalUser) context.Context {
	return context.WithValue(ctx, portalUserContextKey{}, user)
}

func PortalUserFromContext(ctx context.Context) (PortalUser, bool) {
	user, ok := ctx.Value(portalUserContextKey{}).(PortalUser)
	return user, ok
}

// requirePortalUser returns the verified user that a request or a worker put
// into ctx. Routes reach services only after the Portal identity middleware.
func requirePortalUser(ctx context.Context) (PortalUser, error) {
	user, ok := PortalUserFromContext(ctx)
	if !ok || strings.TrimSpace(user.UID) == "" {
		return PortalUser{}, safeMessageError{message: "未经过 Portal Gateway 身份验证"}
	}
	return user, nil
}
