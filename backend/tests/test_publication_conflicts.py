from copy import deepcopy

import pytest
from test_auth import CSRF_HEADERS, register
from test_plans import publication
from test_projects import accept, create_project, invite
from test_specs import specification


@pytest.mark.parametrize(
    ("kind", "make_payload", "content_key"),
    [
        ("plan", publication, "content"),
        ("spec", specification, "items"),
    ],
)
def test_two_leaders_cannot_publish_from_stale_baseline(
    auth_environment, kind, make_payload, content_key
):
    first = auth_environment.client
    register(first, "first-leader")
    project = create_project(first)
    second = auth_environment.make_client()
    register(second, "second-leader")
    assert accept(second, invite(first, project["id"], "leader")).status_code == 200
    path = f"/api/projects/{project['id']}/{kind}/versions"
    initial = make_payload()
    del initial["base_version"]
    assert first.post(path, json=initial, headers=CSRF_HEADERS).status_code == 422
    initial["base_version"] = None
    assert first.post(path, json=initial, headers=CSRF_HEADERS).status_code == 201
    a = deepcopy(initial)
    b = deepcopy(initial)
    a["base_version"] = b["base_version"] = 1
    a["change_note"] = "负责人 A 的修改"
    b["change_note"] = "负责人 B 的修改"
    a_response = first.post(path, json=a, headers=CSRF_HEADERS)
    assert a_response.status_code == 201
    stale = second.post(path, json=b, headers=CSRF_HEADERS)
    assert stale.status_code == 409
    versions = first.get(path).json()
    assert [v["version"] for v in versions] == [2, 1]
    assert versions[0]["change_note"] == a["change_note"]
    assert versions[0][content_key] == a_response.json()[content_key]
    b["base_version"] = 2
    assert second.post(path, json=b, headers=CSRF_HEADERS).json()["version"] == 3
