import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app


@pytest.fixture
def settings(tmp_path):
    return Settings(
        _env_file=None,
        llm_provider="mock",
        anthropic_api_key=None,
        database_path=tmp_path / "test.db",
        demo_mode=True,
        seed_demo_data=False,
    )


def sign_in(client, name="Maya"):
    """Sign the test client in as one of the demo staff."""
    people = client.get("/api/auth/me").json()["demo_staff"]
    person = next(p for p in people if p["name"].startswith(name))
    assert client.post("/api/auth/demo", json={"staff_id": person["id"]}).status_code == 200
    return person


class Customer:
    """A browser with the widget open: remembers its conversation and token."""

    def __init__(self, client):
        self.client, self.id, self.token = client, None, None

    @property
    def headers(self):
        return {"X-Conversation-Token": self.token or ""}

    def say(self, message, **extra):
        res = self.client.post("/api/chat", headers=self.headers,
                               json={"message": message, "conversation_id": self.id, **extra})
        assert res.status_code == 200, res.text
        body = res.json()
        self.id, self.token = body["conversation_id"], body["token"] or self.token
        return body

    def ticket(self):
        """The staff's view of this chat's newest ticket (the client must be signed in)."""
        return self.client.get(f"/api/conversations/{self.id}").json()["tickets"][0]

    def post(self, path, json=None):
        return self.client.post(f"/api/conversations/{self.id}/{path}", json=json, headers=self.headers)

    def get(self, path):
        return self.client.get(f"/api/conversations/{self.id}/{path}", headers=self.headers)


@pytest.fixture
def client(settings):
    """Signed in as Maya, a team lead."""
    with TestClient(create_app(settings)) as c:
        sign_in(c)
        yield c


@pytest.fixture
def visitor(client):
    return Customer(client)
