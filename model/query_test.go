package model

import "testing"

func TestListPaginationNormalization(t *testing.T) {
	tests := []struct {
		name                       string
		page, size                 int
		wantPage, wantSize, offset int
	}{
		{name: "defaults", wantPage: 1, wantSize: 20},
		{name: "negative", page: -2, size: -1, wantPage: 1, wantSize: 20},
		{name: "explicit", page: 3, size: 7, wantPage: 3, wantSize: 7, offset: 14},
		{name: "cap", page: 2, size: 501, wantPage: 2, wantSize: 500, offset: 500},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			query := Query{Page: tt.page, PageSize: tt.size}
			operation := OperationLogQuery{Page: tt.page, PageSize: tt.size}
			member := PortalMemberQuery{Page: tt.page, PageSize: tt.size}
			query.Normalize()
			operation.Normalize()
			member.Normalize()
			want := [3]int{tt.wantPage, tt.wantSize, tt.offset}
			for name, got := range map[string][3]int{
				"assets":     {query.Page, query.PageSize, query.Offset()},
				"operations": {operation.Page, operation.PageSize, operation.Offset()},
				"members":    {member.Page, member.PageSize, member.Offset()},
			} {
				if got != want {
					t.Errorf("%s pagination = %v, want %v", name, got, want)
				}
			}
		})
	}
}
