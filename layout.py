import os
import sys

sys.path.insert(0, os.path.join(os.environ["FRUITBASKET"],"sdk/layout"))
from phonekit import App, look
from phonekit.portrait import screen

app = App(
    name="T3 Code",
    slug="t3reader",
    version="0.1",
    author="FruitBasket",
    description="Chat with T3 Code",
    glyph="APP_ICON_CONTACTS_SMALL",
    icon=os.path.join(os.environ["T3_SOURCE"], "assets/prod/black-ios-1024.png"),
    header=False,
    **look.app_args(),
)
screen(app)
app.main()
