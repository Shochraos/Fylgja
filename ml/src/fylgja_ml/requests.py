"""What every program of this package checks about its request: the types of the fields and the memory that it may need."""

import resource
from typing import Any


def field(entry: dict[str, Any], name: str, *kinds: type) -> Any:
    """The value of a field. Its type must match exactly, because Python counts a bool as an int."""
    value = entry[name]
    if type(value) not in kinds:
        raise TypeError(f"{name} has another type")
    return value


def limit_memory(address_space: int) -> None:
    """Lets a request that needs more memory end with an error. A lower limit from outside stays."""
    given = [each for each in resource.getrlimit(resource.RLIMIT_AS) if each != resource.RLIM_INFINITY]
    lowest = min([address_space, *given])
    resource.setrlimit(resource.RLIMIT_AS, (lowest, lowest))
