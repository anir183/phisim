from sqlalchemy import desc, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from phisim.infra.sqlite.models.event import Event


class EventRepository:
    def __init__(self, session: Session) -> None:
        self.session = session

    def create(self, event: Event) -> Event:
        self.session.add(event)

        try:
            self.session.commit()
        except IntegrityError:
            self.session.rollback()
            raise

        self.session.refresh(event)

        return event

    def get_by_event_id(self, event_id: str) -> Event | None:
        statement = select(Event).where(Event.event_id == event_id)

        return self.session.scalar(statement)

    def list_by_session(
        self,
        session_id: str,
    ) -> list[Event]:
        statement = (
            select(Event)
            .where(Event.session_id == session_id)
            .order_by(Event.timestamp, Event.id)
        )

        return list(self.session.scalars(statement))

    def list_recent(self, limit: int = 5000) -> list[Event]:
        statement = (
            select(Event)
            .order_by(desc(Event.timestamp), desc(Event.id))
            .limit(limit)
        )

        return list(self.session.scalars(statement))
